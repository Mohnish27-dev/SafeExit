# How to setup replication in postgres

Add this to postgresql.conf and restart
```conf
ssl=on
wal_level = logical
max_replication_slots = 10
max_wal_senders = 10
max_logical_replication_workers = 10
max_worker_processes = 20
```

Create replication login on Server 1 and 2
```sql
CREATE ROLE replication_user WITH LOGIN REPLICATION PASSWORD 'StrongPasswordHere';
GRANT CONNECT ON DATABASE safeexit TO replication_user;
GRANT USAGE ON SCHEMA public TO replication_user;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO replication_user;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT ON TABLES TO replication_user;
```

In server 1 `pg_hba.conf`, allow server 2:
```conf
hostssl    safeexit    replication_user    Server2IP/32    scram-sha-256
```

In server 2 `pg_hba.conf`, allow server 1:
```conf
hostssl    safeexit    replication_user    Server1IP/32    scram-sha-256
```


Create Publication on server 1
```sql
CREATE PUBLICATION server1_publication FOR ALL TABLES;
```

and server 2:
```sql
CREATE PUBLICATION server2_publication FOR ALL TABLES;
```

Create subscriptions on server 1 and 2
```sql
CREATE SUBSCRIPTION server2_subscription CONNECTION 'host=170.2.96.3 port=5432 dbname=safeexit user=replication_user password=NITP@SafeExit#$1234'  PUBLICATION server2_publication WITH (copy_data=true, origin=none);

CREATE SUBSCRIPTION server1_subscription CONNECTION 'host=Server1IP port=5432 dbname=safeexit user=replication_user password=StrongPasswordHere sslmode=verify-full sslrootcert=C:/root.crt' PUBLICATION server1_publication WITH (copy_data=false, origin=none);
```