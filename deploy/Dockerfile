# The data host's image: the Python workers that build NE Surf's forecast, radar, weather and snow data, and the publisher that
# mirrors it to the bucket the app reads (deploy/README.md). Linux x86-64: the GRIB (eccodes) and GeoTIFF (rasterio) readers
# ship as wheels for it, so no system libraries are needed. Build from the repository root:
#   docker compose -f deploy/compose.yml build
FROM python:3.12-slim-bookworm

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    NESURF_CACHE_DIR=/data/cache \
    NESURF_ARCHIVE_DIR=/data/verification \
    NESURF_SERVE_OCEAN=0 \
    NESURF_PRUNE_SNOW_CACHE=1 \
    NESURF_PUBLISH_SOURCES=cache

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# the dependencies alone first (a cached layer), read from pyproject.toml so the two never drift
COPY workers/pyproject.toml workers/pyproject.toml
RUN python -c "import tomllib; print('\n'.join(tomllib.load(open('workers/pyproject.toml','rb'))['project']['dependencies']))" > /tmp/requirements.txt \
 && pip install -r /tmp/requirements.txt pytest \
 && rm /tmp/requirements.txt

# the workers run from their source folder (python -m nesurf.<job> with /app/workers as the working directory), and read the
# app's catalogues: data/ (spots, ocean domain, ETOPO subset) and public/data/ (mountains, terrain, bathymetry)
COPY data/ data/
COPY public/data/ public/data/
COPY workers/ workers/
WORKDIR /app/workers

# the image's own check: the worker tests (no network) must pass before it is used
RUN PYTHONPATH=. python -m pytest -q -p no:cacheprovider tests \
 && find /app -name __pycache__ -prune -exec rm -rf {} +

ENTRYPOINT ["tini", "--"]
