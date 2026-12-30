const express = require('express');
const router = express.Router();
const { uuidParam } = require('../middlewares/validateParams');

// Rejects a malformed :id before any handler runs, so a non-uuid cannot reach a query
// and turn into a 500. See middlewares/validateParams.js.
router.param('id', uuidParam);
const {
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
} = require('../controllers/adminController');
const { getAnalytics } = require('../controllers/adminAnalyticsController');
const { protect } = require('../middlewares/authMiddleware');
const { authorizeRoles } = require('../middlewares/roleMiddleware');

router.get('/overview', protect, authorizeRoles('Admin'), getOverview);
router.get('/analytics', protect, authorizeRoles('Admin'), getAnalytics);
// getUsers pins a Guard's query to role=Student regardless of what's asked.
router.get('/users', protect, authorizeRoles('Admin', 'Guard'), getUsers);
// The roster no longer carries photo bytes; this serves one on demand. Same roles, and
// getUserPhoto re-checks that a Guard is only ever reading a Student.
router.get('/users/:id/photo', protect, authorizeRoles('Admin', 'Guard'), getUserPhoto);
// Photos and signatures lock once their owner sets them; changing one is an admin reset
// that clears it for the owner to upload again.
router.delete('/users/:id/photo', protect, authorizeRoles('Admin'), resetUserPhoto);
router.delete('/users/:id/signature', protect, authorizeRoles('Admin'), resetUserSignature);
// Index-served tallies for the security dashboard, so its 15s refresh does not have to
// page through the roster to add up three numbers.
router.get('/students/counts', protect, authorizeRoles('Admin', 'Guard'), getStudentCounts);

// Student management. There is no per-student unlock and no batch promote: every 1 July
// students update their own details (utils/profileWindow.js); the admin can only reopen
// or close that window for everyone at once.
router.patch('/students/:id', protect, authorizeRoles('Admin'), updateStudent);
router.delete('/students/:id', protect, authorizeRoles('Admin'), deleteStudent);
router.get('/profile-window', protect, authorizeRoles('Admin'), getProfileWindow);
router.post('/profile-window/reopen', protect, authorizeRoles('Admin'), reopenProfileWindow);
router.post('/profile-window/close', protect, authorizeRoles('Admin'), closeProfileWindow);

router.post('/staff', protect, authorizeRoles('Admin'), createStaff);
router.patch('/staff/:id/pin', protect, authorizeRoles('Admin'), resetStaffPin);
router.patch('/staff/:id/scope', protect, authorizeRoles('Admin'), updateStaffScope);
router.patch('/staff/:id/details', protect, authorizeRoles('Admin'), updateStaff);
router.delete('/staff/:id', protect, authorizeRoles('Admin'), removeStaff);

module.exports = router;
