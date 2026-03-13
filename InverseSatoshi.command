#!/bin/bash

# Move to the folder this .command file lives in
cd "$(dirname "$0")"

# First-time setup
if [ ! -d "node_modules" ]; then
  echo "Running first-time setup, please wait..."
  npm install
fi

# Launch
npm start
