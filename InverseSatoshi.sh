#!/bin/bash
echo "Starting InverseSatoshi - BTC Automation..."

# Install dependencies if node_modules doesn't exist
if [ ! -d "node_modules" ]; then
    echo "Running first-time setup, please wait..."
    npm install
fi

# Launch the app
npm start
