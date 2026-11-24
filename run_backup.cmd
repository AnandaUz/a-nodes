@echo off
cd /d "A:\a-node_2.0"
call npx tsx backup_db.ts >> "A:\a-node_2.0\db_backups\backup.log" 2>&1
