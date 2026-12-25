@echo off
rem Seeds test members + the 1:35-2:00 summary data, opens the live sessions,
rem then keeps them alive every 5 seconds. Press Ctrl+C to stop.
set C=exciting_zhukovsky
set DB=ll
cd /d "%~dp0"
docker exec -i %C% psql -U postgres -d %DB% < 0-seed-members.sql
docker exec -i %C% psql -U postgres -d %DB% < fix-joined-date.sql
docker exec -i %C% psql -U postgres -d %DB% < 2-live-start.sql
echo Live data running. Press Ctrl+C to stop.
:loop
docker exec -i %C% psql -U postgres -d %DB% < 3-live-tick.sql > nul
timeout /t 5 /nobreak > nul
goto loop