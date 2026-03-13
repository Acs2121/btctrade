@echo off
echo Starting InverseSatoshi - BTC Automation...

:: Install dependencies if node_modules doesn't exist
if not exist "node_modules" (
    echo Running first-time setup, please wait...
    npm install
)

:: Launch the app
npm start
