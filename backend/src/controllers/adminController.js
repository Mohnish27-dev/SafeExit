const { Op } = require('sequelize');
const {
  sequelize, User, UserPhoto, UserSignature, WebauthnCredential, OutingRequest, LeaveApplication, SOSAlert,
  ScanLog, DelayNotice, EmailOtp,
} = require('../models');
const sseHub = require('../utils/sseHub');
const { ACTIVE_PASS_STATUSES } = require('../config/passStatuses');
const { getOverdueStudentIds, getAwayStudentIds } = require('../utils/overdue');
const { readPageParams, sendPage } = require('../utils/pagination');
const {
  isValidHostel, genderForHostel, canonicalHostelName, isGirlStudent, hideGirlFromGuard, RESIDENCY, RESIDENCIES,
} = require('../config/hostels');
const { ciEquals } = require('../utils/ciCompare');
const { isCollegeEmail, normalizeEmail } = require('../config/emailPolicy');
const { GOOGLE_SIGNIN_ROLES } = require('../utils/googleIdToken');
const {
  annualWindowStart,
  getProfileWindowStart,
  getProfileWindowState,
  canEditProfile,
  reopenProfileWindow: reopenWindow,
  closeProfileWindow: closeWindow,
} = require('../utils/profileWindow');

// 'Overdue' is a derived overlay that the gate scan never writes — it only ever stores
// 'Inside' or 'Outside'. But the campus_status CHECK permits it and legacy rows may carry
// it, so "not inside" is the union of both. Counting bare 'Outside' would leave such a row
// in `total` and in none of the three tiles. Matches caretakerController's occupancy query.
const OUTSIDE_STATUSES = ['Outside', 'Overdue'];

// The occupancy tiles count hostel residents only. A day scholar's campusStatus is never
// written (the gate only logs their movements, see scanController), so counting them would
// put every day scholar in "inside" all night. They are reported as their own number.
const HOSTEL_STUDENT = { role: 'Student', residency: 'Hostel' };
const DAY_SCHOLAR = { role: 'Student', residency: 'DayScholar' };

// The one definition of "overdue" shared by the counts and the roster: stored outside AND
// holding a pass past its return window. A late pass alone is not enough — a stale 'Out'
// row left on a student stored 'Inside' would otherwise be counted in both the inside and
// the overdue tile, and the roster's Overdue filter would disagree with the tile.
// The same rule holds for "on leave": stored outside AND holding a leave still 'Out'.
const countOutsideAmong = (ids) =>
  ids.size
    ? User.count({
      where: { role: 'Student', campusStatus: { [Op.in]: OUTSIDE_STATUSES }, id: { [Op.in]: [...ids] } },
    })
    : 0;

// GET /api/admin/overview — private (Admin)
const getOverview = async (req, res) => {
  try {
    const [
      totalStudents,
      studentsInside,
      studentsOutside,
      overdueIds,
      totalGuards,
      guardsOnDuty,
      totalCaretakers,
      totalWardens,
      activeSOS,
      pendingOutings,
      studentsOut,
      dayScholars,
    ] = await Promise.all([
      User.count({ where: HOSTEL_STUDENT }),
      User.count({ where: { ...HOSTEL_STUDENT, campusStatus: 'Inside' } }),
      User.count({ where: { ...HOSTEL_STUDENT, campusStatus: { [Op.in]: OUTSIDE_STATUSES } } }),
      // 'Overdue' is never stored — derived live from passes still 'Out' past their return window.
      getOverdueStudentIds(),
      User.count({ where: { role: 'Guard' } }),
      User.count({ where: { role: 'Guard', onDuty: true } }),
      User.count({ where: { role: 'Caretaker' } }),
      User.count({ where: { role: 'Warden' } }),
      SOSAlert.count({ where: { status: 'Active' } }),
      OutingRequest.count({ where: { status: 'Pending' } }),
      OutingRequest.count({ where: { status: 'Out' } }),
      User.count({ where: DAY_SCHOLAR }),
    ]);

    // Overdue students are still stored 'Outside' — subtract so the tiles are disjoint.
    const studentsOverdue = await countOutsideAmong(overdueIds);
    const onTimeOutside = Math.max(0, studentsOutside - studentsOverdue);

    res.json({
      students: {
        total: totalStudents,
        inside: studentsInside,
        outside: onTimeOutside,
        overdue: studentsOverdue,
        dayScholars,
      },
      guards: { total: totalGuards, onDuty: guardsOnDuty },
      caretakers: { total: totalCaretakers },
      wardens: { total: totalWardens },
      activeSOS,
      pendingOutings,
      studentsOut
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Guards may only browse students, and only non-confidential fields.
const GUARD_FIELDS = ['id', 'name', 'studentId', 'campusStatus', 'residency', 'lastSeenAt'];
// Read for a guard but not all returned: the gate phones boys who are outside, so a boy's
// number goes out only while he is Outside/Overdue. Girls are phoned by their caretaker
// (see outingController.getOverdueOutings), so a girl's number never goes to a guard.
// gender/hostelName are only read to decide that and are stripped before the response.
// The exception is a student on leave: the guard's On Leave list names a boy's hostel and
// room and a girl's hostel, so hostelName/roomNumber are read for that too.
const GUARD_QUERY_FIELDS = [...GUARD_FIELDS, 'phoneNumber', 'gender', 'hostelName', 'roomNumber'];
const ALL_FIELDS = [
  'id', 'name', 'email', 'role', 'studentId', 'department', 'year', 'roomNumber', 'hostelName',
  'phoneNumber', 'guardianPhoneNumber', 'gender', 'managedGender', 'managedHostel', 'campusStatus', 'residency',
  'lastSeenAt', 'onDuty', 'lastActiveAt', 'webAuthnRegistered', 'profileConfirmedAt', 'createdAt',
];

// GET /api/admin/users?role= — private (Admin/Guard)
//
// Face photos are NOT in this response. Under Mongo that was a promise the projection
// string had to keep: a data URL of a few hundred KB per row turned a roster of 400
// students into a multi-hundred-megabyte JSON document, built in memory and held until the
// socket drained, on an endpoint the security dashboard polls every 15 seconds. Adding one
// word to a projection was all it took to reintroduce.
//
// It is now structural. The bytes are in user_photos, so this query cannot return them at
// any projection; `hasPhoto` comes from a keyed lookup of ids alone, and the bytes come
// from GET /api/admin/users/:id/photo when a row is actually opened.
const getUsers = async (req, res) => {
  try {
    const where = {};
    if (req.query.role) where.role = req.query.role;
    if (req.user.role === 'Guard') where.role = 'Student';

    // Search filter across text columns (name, roll number / studentId, email, phone, room)
    if (req.query.search && String(req.query.search).trim()) {
      const term = `%${String(req.query.search).trim()}%`;
      const searchConditions = [
        { name: { [Op.iLike]: term } },
        { studentId: { [Op.iLike]: term } },
      ];
      // Guards only see GUARD_FIELDS; matching on columns they can't see would let them
      // probe who owns a phone number or email.
      if (req.user.role !== 'Guard') {
        searchConditions.push(
          { email: { [Op.iLike]: term } },
          { phoneNumber: { [Op.iLike]: term } },
          { roomNumber: { [Op.iLike]: term } },
        );
      }
      where[Op.and] = where[Op.and] || [];
      where[Op.and].push({ [Op.or]: searchConditions });
    }

    if (req.query.hostelName && String(req.query.hostelName).trim() && req.query.hostelName !== 'ALL') {
      where.hostelName = { [Op.iLike]: String(req.query.hostelName).trim() };
    }

    if (req.query.year && String(req.query.year).trim() && req.query.year !== 'ALL') {
      where.year = { [Op.iLike]: String(req.query.year).trim() };
    }

    if (req.query.department && String(req.query.department).trim() && req.query.department !== 'ALL') {
      where.department = { [Op.iLike]: String(req.query.department).trim() };
    }

    // Needed both to filter and to overlay, so it is read once, before the query.
    const { overdueIds, onLeaveIds, leaveReturnDates } = await getAwayStudentIds();
    const overdueList = [...overdueIds];

    // Same buckets as getStudentCounts, so a filtered roster lists exactly the students
    // its dashboard tile counted: Outside excludes the overdue and those on leave, and
    // both of those are derived.
    const campusFilter = String(req.query.campusStatus || '').trim();
    if (campusFilter && campusFilter !== 'ALL') {
      // A day scholar's campusStatus is never written, so every status bucket is hostel
      // residents only and day scholars are a bucket of their own (as in the counts).
      where.residency = campusFilter === 'DayScholar' ? RESIDENCY.DAY_SCHOLAR : RESIDENCY.HOSTEL;
      if (campusFilter === 'DayScholar') {
        // residency alone is the filter
      } else if (campusFilter === 'Outside') {
        where.campusStatus = { [Op.in]: OUTSIDE_STATUSES };
        const notOuting = [...overdueList, ...onLeaveIds];
        if (notOuting.length) where.id = { [Op.notIn]: notOuting };
      } else if (campusFilter === 'OnLeave') {
        where.campusStatus = { [Op.in]: OUTSIDE_STATUSES };
        where.id = { [Op.in]: [...onLeaveIds] };
      } else if (campusFilter === 'Overdue') {
        where.campusStatus = { [Op.in]: OUTSIDE_STATUSES };
        where.id = { [Op.in]: overdueList };
      } else {
        where.campusStatus = campusFilter;
      }
    }

    // Guards never see profile state, so never pay for the window lookup either.
    const showsProfileState = req.user.role !== 'Guard';
    // Null when an admin has closed the window: then every student is locked.
    const windowStart = showsProfileState ? await getProfileWindowStart() : null;

    // "Unlocked" is derived — confirmed before the current window opened, or never.
    // Staff rows have no window, so the filter pins itself to students.
    if (showsProfileState && req.query.profileUnlocked !== undefined && req.query.profileUnlocked !== 'ALL') {
      const wantUnlocked = req.query.profileUnlocked === 'true';
      where[Op.and] = where[Op.and] || [];
      if (!windowStart) {
        where[Op.and].push(wantUnlocked ? sequelize.literal('false') : { role: 'Student' });
      } else {
        where[Op.and].push(
          wantUnlocked
            ? {
              role: 'Student',
              [Op.or]: [{ profileConfirmedAt: null }, { profileConfirmedAt: { [Op.lt]: windowStart } }],
            }
            : { profileConfirmedAt: { [Op.gte]: windowStart } }
        );
      }
    }

    const { limit, skip } = readPageParams(req);
    const users = await User.findAll({
      where,
      attributes: req.user.role === 'Guard' ? GUARD_QUERY_FIELDS : ALL_FIELDS,
      order: [['createdAt', 'DESC']],
      offset: skip,
      limit,
      raw: true,
    });

    // Which of these rows has a photo, without transferring any. Scoped to the page's ids,
    // so this second query stays as bounded as the first, and it reads user_photos.user_id
    // — a primary key — so it never touches a blob page.
    const ids = users.map((u) => u.id);
    const withPhoto = ids.length
      ? await UserPhoto.findAll({ where: { userId: { [Op.in]: ids } }, attributes: ['userId'], raw: true })
      : [];
    const photoIds = new Set(withPhoto.map((p) => String(p.userId)));
    // Same keyed lookup for signatures, admin only: it drives the reset buttons there.
    const withSignature = ids.length && req.user.role !== 'Guard'
      ? await UserSignature.findAll({ where: { userId: { [Op.in]: ids } }, attributes: ['userId'], raw: true })
      : [];
    const signatureIds = new Set(withSignature.map((s) => String(s.userId)));

    // Overlay derived (never persisted) 'Overdue' and 'OnLeave' onto students who are
    // outside. A legacy stored 'Overdue' with no late pass reads as 'Outside', which is the
    // tile the counts put it in.
    for (const u of users) {
      if (OUTSIDE_STATUSES.includes(u.campusStatus)) {
        const id = String(u.id);
        u.campusStatus = overdueIds.has(id) ? 'Overdue' : onLeaveIds.has(id) ? 'OnLeave' : 'Outside';
        if (u.campusStatus === 'OnLeave') {
          u.expectedReturnDate = leaveReturnDates ? leaveReturnDates.get(id) || null : null;
        }
      }
      if (req.user.role === 'Guard') {
        if (u.campusStatus === 'OnLeave') {
          // On leave: a boy's number, hostel and room; a girl's hostel name only, the same
          // rule as everywhere else a guard sees a girl (config/hostels.hideGirlFromGuard).
          // A leave is never overdue, however late it runs (utils/overdue.js).
          hideGirlFromGuard(u);
        } else {
          // Otherwise only a boy who is outside gets his number, and nobody's hostel or room.
          if (!OUTSIDE_STATUSES.includes(u.campusStatus) || isGirlStudent(u)) delete u.phoneNumber;
          delete u.hostelName;
          delete u.roomNumber;
        }
        delete u.gender;
      }
      u.hasPhoto = photoIds.has(String(u.id));
      if (req.user.role !== 'Guard') u.hasSignature = signatureIds.has(String(u.id));
      if (showsProfileState) u.profileUnlocked = canEditProfile(u, windowStart);
      // raw:true skips the model's toJSON, so the `_id` contract is applied by hand here.
      u._id = u.id;
    }

    return sendPage(res, users, {
      limit,
      skip,
      label: 'admin/users',
      count: () => User.count({ where }),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// GET /api/admin/users/:id/photo — private (Admin/Guard)
//
// One student's face photo, on demand. Returned as JSON carrying the stored data URL
// rather than raw image bytes, so the client fetches it through apiFetch with its
// tab-scoped Bearer token. An <img src> would have to fall back to the shared cookie,
// and per the note in authMiddleware.js cookies are not tab-scoped: a browser with a
// second role logged in elsewhere would authorise the request as the wrong user.
const getUserPhoto = async (req, res) => {
  try {
    const user = await User.findByPk(req.params.id, {
      attributes: ['id', 'role'],
      include: ['photoRow'],
    });

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    // Mirrors the roster fence in getUsers: a guard may only look at students.
    if (req.user.role === 'Guard' && user.role !== 'Student') {
      return res.status(403).json({ message: 'Not authorised to view this photo.' });
    }

    // Immutable per upload and only ever read by staff, so let the browser keep it for
    // the session — this endpoint exists to be called once per row that gets opened.
    res.set('Cache-Control', 'private, max-age=300');
    // The virtual rebuilds the exact data URL from the bytea + mime pair.
    res.json({ photo: user.photo || null });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// GET /api/admin/students/counts — private (Admin/Guard)
//
// The security dashboard needs three numbers, and used to get them by downloading every
// student row every 15 seconds and tallying campusStatus client-side. That is the most
// expensive possible way to count, and once getUsers became paginated it was also wrong:
// a campus past PAGE_DEFAULT_LIMIT would have shown the tally of the first page only.
// These are index-served counts, so the answer costs the same at 40 students or 4000.
const getStudentCounts = async (req, res) => {
  try {
    const [total, inside, outside, { overdueIds, onLeaveIds }, dayScholars] = await Promise.all([
      User.count({ where: HOSTEL_STUDENT }),
      User.count({ where: { ...HOSTEL_STUDENT, campusStatus: 'Inside' } }),
      User.count({ where: { ...HOSTEL_STUDENT, campusStatus: { [Op.in]: OUTSIDE_STATUSES } } }),
      getAwayStudentIds(),
      User.count({ where: DAY_SCHOLAR }),
    ]);

    // Same disjoint-tiles rule as getOverview: overdue students and students on leave are
    // still stored 'Outside', so both have to come back out of that bucket.
    const [overdue, onLeave] = await Promise.all([
      countOutsideAmong(overdueIds),
      countOutsideAmong(onLeaveIds),
    ]);

    res.json({
      total,
      inside,
      outside: Math.max(0, outside - overdue - onLeave),
      onLeave,
      overdue,
      dayScholars,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Trim, lowercase, strip whitespace — must match the login pages' helper.
const buildStaffLoginId = (id) => (id || '').trim().toLowerCase().replace(/\s+/g, '');

// One caretaker account per hostel; exceptId lets a caretaker re-save its own hostel
// without a duplicate conflict.
const findStaffForHostel = (role, managedHostel, exceptId) =>
  User.findOne({
    where: {
      role,
      managedHostel,
      ...(exceptId ? { id: { [Op.ne]: exceptId } } : {}),
    },
  });

const findCaretakerForHostel = (managedHostel, exceptId) =>
  findStaffForHostel('Caretaker', managedHostel, exceptId);

// POST /api/admin/staff — private (Admin)
//
// Two kinds of staff account. Guards and caretakers get an ID + PIN, as before. Wardens
// and the Chief Warden are professors with a college mailbox: they are provisioned by
// that email alone, carry no password at all, and sign in with Google (authController
// googleLogin). A hostel may have several wardens (warden + assistant wardens).
const createStaff = async (req, res) => {
  try {
    const { name, staffId, role, pin, phoneNumber, managedHostel, email } = req.body;
    const googleRole = GOOGLE_SIGNIN_ROLES.includes(role);

    if (!name || !name.trim()) {
      return res.status(400).json({ message: 'Name is required.' });
    }
    // The admin is the one Google account in config/adminAllowlist.js — this endpoint can't mint one.
    if (!['Caretaker', 'Warden', 'ChiefWarden', 'Guard'].includes(role)) {
      return res.status(400).json({ message: 'Role must be Caretaker, Warden, Chief Warden, or Guard.' });
    }
    if (googleRole) {
      if (!isCollegeEmail(email)) {
        return res.status(400).json({ message: 'Enter the college email (ending in @nitp.ac.in) they sign in to Google with.' });
      }
    } else {
      if (!staffId || !staffId.trim()) {
        return res.status(400).json({ message: 'A staff ID is required.' });
      }
      if (!pin || String(pin).trim().length < 4) {
        return res.status(400).json({ message: 'An initial PIN of at least 4 characters is required.' });
      }
    }
    // A caretaker/warden must be tied to exactly one hostel for request routing and privacy.
    if ((role === 'Caretaker' || role === 'Warden') && !isValidHostel(managedHostel)) {
      return res.status(400).json({ message: `Select the ${role.toLowerCase()}'s hostel.` });
    }
    if (role === 'Caretaker') {
      const hostel = canonicalHostelName(managedHostel);
      const existing = await findCaretakerForHostel(hostel);
      if (existing) {
        return res.status(409).json({
          message: `${hostel} hostel already has a caretaker account (${existing.loginId}). Share that ID with the new caretaker, or reset its PIN — don't create a second one.`,
        });
      }
    }
    // The Chief Warden is campus-wide, so there is no hostel scope and only one
    // account is needed. Admin can remove and re-add that account from People.
    if (role === 'ChiefWarden') {
      const existing = await User.findOne({ where: { role: 'ChiefWarden' } });
      if (existing) {
        return res.status(409).json({
          message: `A Chief Warden account already exists (${existing.email || existing.loginId}). Remove it before adding another.`,
        });
      }
    }

    // A Google account's identity is its email, so it is also its loginId.
    const loginId = googleRole ? normalizeEmail(email) : buildStaffLoginId(staffId);
    const exists = await User.findOne({ where: { [Op.or]: [{ loginId }, { email: loginId }] } });
    if (exists) {
      return res.status(400).json({
        message: googleRole
          ? `${loginId} already has an account (${exists.role}).`
          : 'An account with this ID already exists.',
      });
    }

    const scoped = role === 'Caretaker' || role === 'Warden';
    const user = await User.create({
      name: name.trim(),
      loginId,
      email: googleRole ? loginId : null,
      // No password for Google accounts: there is nothing to leak. Otherwise hashed by
      // the User model's beforeSave hook.
      password: googleRole ? null : String(pin).trim(),
      role,
      studentId: googleRole ? null : staffId.trim(),
      phoneNumber,
      // Caretakers AND wardens carry a specific hostel; managedGender is derived for the
      // auto-approval rules and the gender-wide SOS scope. The canonical spelling is
      // required, not merely tidy: managed_hostel is a foreign key to hostels(name).
      managedHostel: scoped ? canonicalHostelName(managedHostel) : null,
      managedGender: scoped ? genderForHostel(managedHostel) : null,
    });

    res.status(201).json({
      _id: user.id,
      name: user.name,
      loginId: user.loginId,
      email: user.email,
      role: user.role,
      studentId: user.studentId,
      phoneNumber: user.phoneNumber,
      managedHostel: user.managedHostel,
      managedGender: user.managedGender,
      createdAt: user.createdAt,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// PATCH /api/admin/staff/:id/pin — private (Admin); also revokes passkeys so a lost device
// can't keep signing in.
const resetStaffPin = async (req, res) => {
  try {
    const { pin } = req.body;
    if (!pin || String(pin).trim().length < 4) {
      return res.status(400).json({ message: 'A new PIN of at least 4 characters is required.' });
    }

    const user = await User.findByPk(req.params.id);
    // Staff only — never resets a student's or another admin's credentials.
    if (!user || !['Caretaker', 'Warden', 'ChiefWarden', 'Guard'].includes(user.role)) {
      return res.status(404).json({ message: 'Staff member not found.' });
    }
    // Setting a PIN on a warden would re-open exactly the door Google sign-in closed.
    if (GOOGLE_SIGNIN_ROLES.includes(user.role)) {
      return res.status(400).json({
        message: 'Wardens sign in with their college Google account and have no PIN. To revoke access, remove the account.',
      });
    }

    // The new PIN and the passkey revocation must land together. This endpoint exists for
    // a lost or compromised device: committing the PIN change while the credential rows
    // survived would report a successful reset while the lost device could still sign in.
    // Under Mongo both lived on one document so a single save() covered it; the
    // credentials are their own table now, so the transaction is what restores that.
    await sequelize.transaction(async (tx) => {
      user.password = String(pin).trim(); // re-hashed by the beforeSave hook
      user.webAuthnRegistered = false;
      user.currentChallenge = null;
      await user.save({ transaction: tx });
      await WebauthnCredential.destroy({ where: { userId: user.id }, transaction: tx });
    });

    res.json({ message: 'PIN reset. The staff member must sign in with the new PIN.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// PATCH /api/admin/staff/:id/scope — private (Admin); an unassigned caretaker sees no students until scoped.
const updateStaffScope = async (req, res) => {
  try {
    const { managedHostel } = req.body;
    const user = await User.findByPk(req.params.id);
    if (!user || !['Caretaker', 'Warden'].includes(user.role)) {
      return res.status(404).json({ message: 'Staff member not found.' });
    }

    if (!isValidHostel(managedHostel)) {
      return res.status(400).json({ message: 'Select a valid campus hostel.' });
    }
    const hostel = canonicalHostelName(managedHostel);

    // One caretaker per hostel. Wardens have no such limit: a hostel has a warden and
    // assistant wardens, all of whom share its forwarded queue.
    if (user.role === 'Caretaker') {
      const clash = await findCaretakerForHostel(hostel, user.id);
      if (clash) {
        return res.status(409).json({
          message: `${hostel} hostel already has a caretaker account (${clash.loginId}). Remove or reassign that one first.`,
        });
      }
    }

    // Keep the derived gender in step with the assigned hostel.
    user.managedHostel = hostel;
    user.managedGender = genderForHostel(hostel);
    await user.save();

    res.json({
      _id: user.id,
      name: user.name,
      loginId: user.loginId,
      role: user.role,
      managedHostel: user.managedHostel,
      managedGender: user.managedGender,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// DELETE /api/admin/staff/:id — private (Admin)
const removeStaff = async (req, res) => {
  try {
    const user = await User.findByPk(req.params.id);
    if (!user || !['Caretaker', 'Warden', 'ChiefWarden', 'Guard'].includes(user.role)) {
      return res.status(404).json({ message: 'Staff member not found.' });
    }

    // The schema decides what happens to what this staff member touched, and it is worth
    // knowing which: the passes they approved, forwarded or were routed keep their history
    // with the reference set to NULL (ON DELETE SET NULL), their scan logs keep the
    // movement and lose the guard attribution, and their push subscriptions and passkeys
    // are removed with them (ON DELETE CASCADE). Nothing they decided disappears.
    await user.destroy();
    res.json({ message: 'Staff member removed.' });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// PATCH /api/admin/staff/:id/details — private (Admin)
// Updates editable profile fields: name, phone number, and email (for Google-sign-in roles).
// Does NOT touch loginId, PIN, hostel scope, or role — those have their own endpoints.
const updateStaff = async (req, res) => {
  try {
    const user = await User.findByPk(req.params.id);
    if (!user || !['Caretaker', 'Warden', 'ChiefWarden', 'Guard'].includes(user.role)) {
      return res.status(404).json({ message: 'Staff member not found.' });
    }

    const { name, phoneNumber, email } = req.body;

    if (name !== undefined) {
      const trimmed = String(name || '').trim();
      if (!trimmed) return res.status(400).json({ message: 'Name cannot be empty.' });
      user.name = trimmed;
    }

    if (phoneNumber !== undefined) {
      user.phoneNumber = String(phoneNumber || '').trim() || null;
    }

    // Email is the loginId for Google-sign-in roles (Warden, ChiefWarden).
    // Updating it changes who can sign in, so validate it's a college address.
    if (email !== undefined) {
      if (!GOOGLE_SIGNIN_ROLES.includes(user.role)) {
        return res.status(400).json({
          message: 'Email is not editable for PIN-based accounts. Only name and phone can be changed.',
        });
      }
      const normalised = normalizeEmail(email);
      if (!isCollegeEmail(normalised)) {
        return res.status(400).json({ message: 'Email must be a college address (@nitp.ac.in).' });
      }
      // Block if a different account already owns this email.
      const clash = await User.findOne({
        where: { email: normalised, id: { [Op.ne]: user.id } },
      });
      if (clash) {
        return res.status(409).json({ message: `${normalised} is already registered to another account.` });
      }
      user.email = normalised;
      user.loginId = normalised; // loginId is the email for Google accounts
    }

    await user.save();

    res.json({
      _id: user.id,
      name: user.name,
      email: user.email,
      phoneNumber: user.phoneNumber,
      loginId: user.loginId,
      role: user.role,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Owners set their photo/signature once and cannot change it (authController
// updateUserProfile). These are the only way to change one: the admin clears it, and the
// owner uploads a fresh one, which locks again. Clearing rather than uploading here keeps
// the new image coming from the owner's own device and camera.

// DELETE /api/admin/users/:id/photo — private (Admin); students only, the photos the gate checks.
const resetUserPhoto = async (req, res) => {
  try {
    const user = await User.findByPk(req.params.id, { attributes: ['id', 'name', 'role'] });
    if (!user || user.role !== 'Student') {
      return res.status(404).json({ message: 'Student not found.' });
    }
    await User.setPhoto(user.id, null);
    res.json({ message: `Profile photo cleared for ${user.name}. They can now upload a new one.` });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// DELETE /api/admin/users/:id/signature — private (Admin); students and signing staff.
const resetUserSignature = async (req, res) => {
  try {
    const user = await User.findByPk(req.params.id, { attributes: ['id', 'name', 'role'] });
    if (!user || user.role === 'Admin') {
      return res.status(404).json({ message: 'User not found.' });
    }
    await User.setSignature(user.id, null);
    res.json({ message: `Signature cleared for ${user.name}. They can now add a new one.` });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// PATCH /api/admin/students/:id — private (Admin)
const updateStudent = async (req, res) => {
  try {
    const student = await User.findByPk(req.params.id);
    if (!student || student.role !== 'Student') {
      return res.status(404).json({ message: 'Student not found.' });
    }

    const {
      name,
      studentId,
      department,
      year,
      roomNumber,
      hostelName,
      residency,
      gender,
      phoneNumber,
      guardianPhoneNumber,
      email,
    } = req.body;

    if (residency !== undefined && !RESIDENCIES.includes(residency)) {
      return res.status(400).json({ message: 'Residency must be Hostel or DayScholar.' });
    }

    if (name !== undefined) {
      if (!name || !String(name).trim()) {
        return res.status(400).json({ message: 'Name cannot be empty.' });
      }
      student.name = String(name).trim();
    }

    if (studentId !== undefined) {
      const roll = String(studentId || '').trim();
      if (!roll) {
        return res.status(400).json({ message: 'Roll number cannot be empty.' });
      }
      const collision = await User.findOne({
        where: {
          id: { [Op.ne]: student.id },
          [Op.or]: [
            ciEquals('student_id', roll),
            ciEquals('login_id', roll),
          ],
        },
      });
      if (collision) {
        return res.status(409).json({ message: `Roll number "${roll}" is already in use by another account.` });
      }
      if (student.loginId && student.studentId && student.loginId.toLowerCase() === student.studentId.toLowerCase()) {
        student.loginId = roll.toLowerCase();
      }
      student.studentId = roll;
    }

    if (department !== undefined) {
      student.department = department ? String(department).trim() : null;
    }

    if (year !== undefined) {
      student.year = year ? String(year).trim() : null;
    }

    if (roomNumber !== undefined) {
      student.roomNumber = roomNumber ? String(roomNumber).trim() : null;
    }

    if (phoneNumber !== undefined) {
      const phone = String(phoneNumber || '').trim();
      if (phone && !/^\d{10,15}$/.test(phone)) {
        return res.status(400).json({ message: 'Phone number must be 10 to 15 digits.' });
      }
      student.phoneNumber = phone || null;
    }

    if (guardianPhoneNumber !== undefined) {
      const gPhone = String(guardianPhoneNumber || '').trim();
      if (gPhone && !/^\d{10,15}$/.test(gPhone)) {
        return res.status(400).json({ message: 'Guardian phone number must be 10 to 15 digits.' });
      }
      if (gPhone && student.phoneNumber && gPhone === student.phoneNumber) {
        return res.status(400).json({ message: 'Guardian phone number must be different from student phone number.' });
      }
      student.guardianPhoneNumber = gPhone || null;
    }

    if (hostelName !== undefined) {
      const hName = String(hostelName || '').trim();
      if (hName && !isValidHostel(hName)) {
        return res.status(400).json({ message: 'Please select a valid campus hostel.' });
      }
      if (hName) {
        student.hostelName = canonicalHostelName(hName);
        student.gender = genderForHostel(hName);
      }
    }

    // Hostel resident <-> day scholar. The admin may do this at any time of year, but not
    // while a pass is live: a student out on an outing who became a day scholar would leave
    // that outing open, and overdue, for ever.
    const nextResidency = residency ?? student.residency;
    if (nextResidency !== student.residency) {
      const activeWhere = { studentId: student.id, status: { [Op.in]: ACTIVE_PASS_STATUSES } };
      const [liveOutings, liveLeaves] = await Promise.all([
        OutingRequest.count({ where: activeWhere }),
        LeaveApplication.count({ where: activeWhere }),
      ]);
      if (liveOutings || liveLeaves) {
        return res.status(409).json({
          message: 'This student has an outing or leave in progress. It must be completed or cancelled before changing their residency.',
        });
      }
      student.residency = nextResidency;
      // Means nothing for a day scholar; restarts at the default whichever way they move.
      student.campusStatus = 'Inside';
    }
    if (nextResidency === RESIDENCY.DAY_SCHOLAR) {
      if (String(hostelName || '').trim()) {
        return res.status(400).json({ message: 'A day scholar has no hostel. Set residency to Hostel to assign one.' });
      }
      student.hostelName = null;
      student.roomNumber = null;
      // Nothing implies a day scholar's gender, so it is theirs to state and the admin's to fix.
      if (gender !== undefined) student.gender = gender;
      if (!['Male', 'Female'].includes(student.gender)) {
        return res.status(400).json({ message: "Please set the day scholar's gender (Male or Female)." });
      }
    } else if (!student.hostelName) {
      return res.status(400).json({ message: 'Please select a valid campus hostel.' });
    }

    if (email !== undefined) {
      const mail = String(email || '').trim().toLowerCase();
      if (mail) {
        const mailCollision = await User.findOne({
          where: {
            id: { [Op.ne]: student.id },
            [Op.or]: [
              ciEquals('email', mail),
              ciEquals('login_id', mail),
            ],
          },
        });
        if (mailCollision) {
          return res.status(409).json({ message: `Email "${mail}" is already in use by another account.` });
        }
        student.email = mail;
      }
    }

    await student.save();

    res.json({
      message: 'Student details updated successfully.',
      student: {
        _id: student.id,
        id: student.id,
        name: student.name,
        loginId: student.loginId,
        studentId: student.studentId,
        department: student.department,
        year: student.year,
        roomNumber: student.roomNumber,
        hostelName: student.hostelName,
        residency: student.residency,
        gender: student.gender,
        phoneNumber: student.phoneNumber,
        guardianPhoneNumber: student.guardianPhoneNumber,
        email: student.email,
        profileUnlocked: canEditProfile(student, await getProfileWindowStart()),
        campusStatus: student.campusStatus,
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// DELETE /api/admin/students/:id — private (Admin)
//
// Erases the student and everything they own, so they can register again from scratch with
// the same email and roll number. Deliberately unconditional: it is the way out when a
// student's records are inconsistent, so being outside, on leave or overdue never blocks it.
const deleteStudent = async (req, res) => {
  try {
    const student = await sequelize.transaction(async (tx) => {
      // The lock makes a gate scan or a new application for this student wait; once this
      // commits, theirs matches no student and is refused instead of leaving orphan rows.
      const row = await User.findOne({
        where: { id: req.params.id, role: 'Student' },
        attributes: ['id', 'name', 'studentId', 'email'],
        lock: tx.LOCK.UPDATE,
        transaction: tx,
      });
      if (!row) return null;

      // History references the student with ON DELETE RESTRICT, so it goes first. Scan logs
      // go before the passes: deleting a pass sets the log's outing_id/leave_id to NULL,
      // which scan_logs_pass_type_matches refuses.
      const owned = { where: { studentId: row.id }, transaction: tx };
      await ScanLog.destroy(owned);
      await DelayNotice.destroy(owned);
      await SOSAlert.destroy(owned);
      await OutingRequest.destroy(owned);
      await LeaveApplication.destroy(owned);
      // Not a foreign key. A code sent for the old account must not outlive it.
      if (row.email) {
        await EmailOtp.destroy({ where: { email: row.email.toLowerCase() }, transaction: tx });
      }
      // Photo, signature, close contacts, passkeys and push subscriptions cascade.
      await row.destroy({ transaction: tx });
      return row;
    });

    if (!student) {
      return res.status(404).json({ message: 'Student not found.' });
    }

    // Nothing in the database remembers the account now, so the server log is the only trace.
    console.log(`[admin] student account ${student.studentId || student.id} deleted by admin ${req.user._id}`);

    // After the commit, so staff dashboards re-read counts and rosters without the student.
    sseHub.broadcast('outing:changed', { reason: 'student-deleted', student: String(student.id) });
    sseHub.broadcast('leave:changed', { reason: 'student-deleted', student: String(student.id) });

    res.json({ message: `${student.name}'s account was deleted. They can now register again.` });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// GET /api/admin/profile-window — private (Admin)
//
// The annual profile-update window, for the People screen: when it opened, whether that was
// 1 July or an admin's reopen, whether an admin has closed it early, and how many students
// did not confirm in it.
const getProfileWindow = async (req, res) => {
  try {
    const now = new Date();
    const { start: windowStart, open, reopenedAt, closedAt } = await getProfileWindowState(now);
    const annualStart = annualWindowStart(now);
    const nextAnnual = new Date(annualStart);
    nextAnnual.setUTCFullYear(nextAnnual.getUTCFullYear() + 1);

    const [totalStudents, pendingStudents] = await Promise.all([
      User.count({ where: { role: 'Student' } }),
      User.count({
        where: {
          role: 'Student',
          [Op.or]: [{ profileConfirmedAt: null }, { profileConfirmedAt: { [Op.lt]: windowStart } }],
        },
      }),
    ]);

    res.json({
      windowStart,
      openedBy: windowStart.getTime() === annualStart.getTime() ? 'annual' : 'admin',
      reopenedAt,
      open,
      closedAt,
      nextAnnualOpen: nextAnnual,
      totalStudents,
      pendingStudents,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// POST /api/admin/profile-window/reopen — private (Admin)
//
// Opens profile editing for every student at once, outside the 1 July cycle. One write:
// everyone who confirmed before this moment becomes editable, and each locks again on
// their own submit. There is deliberately no per-student unlock.
const reopenProfileWindow = async (req, res) => {
  try {
    const reopenedAt = await reopenWindow();
    const pendingStudents = await User.count({ where: { role: 'Student' } });
    res.json({
      message: `Profile editing is now open for all ${pendingStudents} student(s). Each profile locks again once that student saves.`,
      windowStart: reopenedAt,
      pendingStudents,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// POST /api/admin/profile-window/close — private (Admin)
//
// Locks profile editing for every student now, until the next 1 July or an admin reopen,
// whichever comes first. One write, like reopen: no student row changes, so students who
// never updated still show as not having updated in this window.
const closeProfileWindow = async (req, res) => {
  try {
    const closedAt = await closeWindow();
    res.json({
      message: 'Profile editing is now locked for all students. It opens again on 1 July, or when you reopen it.',
      closedAt,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  getOverview,
  getUsers,
  getUserPhoto,
  getStudentCounts,
  createStaff,
  resetStaffPin,
  updateStaffScope,
  removeStaff,
  updateStaff,
  updateStudent,
  deleteStudent,
  getProfileWindow,
  reopenProfileWindow,
  closeProfileWindow,
  resetUserPhoto,
  resetUserSignature,
};
