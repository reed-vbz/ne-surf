#!/bin/zsh
# Builds a complete matching wave forecast before atomically publishing it locally.
set -euo pipefail
cd "$(dirname "$0")/../workers"
exec .venv/bin/python -m nesurf.refresh_forecast "$@"
