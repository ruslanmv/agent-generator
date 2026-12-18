# syntax=docker/dockerfile:1.7
# Shared image for local testing and Hugging Face deployment.
ARG SOURCE_DIR=source
FROM node:20-alpine AS spa-build
ARG SOURCE_DIR
WORKDIR /spa
ENV CI=true npm_config_audit=false npm_config_fund=false
COPY ${SOURCE_DIR}/frontend/package.json ${SOURCE_DIR}/frontend/package-lock.json ./
RUN npm ci
COPY ${SOURCE_DIR}/frontend/ ./
ENV AG_BUILD_CHANNEL=hf
RUN npm run build && test -f dist/index.html

FROM python:3.11-slim
ARG SOURCE_DIR
# Many people share this Space: everyone signs in with Hugging Face and gets a private
# workspace. Limits are per person unless named otherwise (AG_MAX_CONCURRENT_RUNS is
# the whole Space). A Space variable with the same name replaces any value here.
# AG_TRUST_PROXY: rate limits key on the address Hugging Face's proxy appends.
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 \
    AG_ENV=prod AG_AUTH_MODE=password AG_ALLOW_SIGNUP=false \
    AG_OLLABRIDGE_URL=https://app.ollabridge.com \
    AG_SPA_DIR=/app/frontend_dist AG_DATA_DIR=/app/data \
    AG_DATABASE_URL=sqlite+aiosqlite:////app/data/agent_generator.db \
    AG_AUTO_MIGRATE=true AG_WORKER_MODE=embedded \
    AG_ALLOW_PRIVATE_MODEL_URLS=false AG_ALLOW_PRIVATE_TOOL_URLS=false \
    AG_TRUST_PROXY=true AG_TRUST_PROXY_HOPS=1 \
    AG_MAX_CONCURRENT_RUNS=3 AG_MAX_CONCURRENT_RUNS_PER_USER=1 \
    AG_MAX_QUEUED_RUNS_PER_USER=2 AG_MAX_RUNS_PER_DAY=20 AG_MAX_AGENTS_PER_USER=20 \
    AG_MAX_KNOWLEDGE_FILES_PER_AGENT=20 AG_MAX_KNOWLEDGE_BYTES_PER_AGENT=20971520
WORKDIR /app
COPY ${SOURCE_DIR}/pyproject.toml ${SOURCE_DIR}/README.md ${SOURCE_DIR}/LICENSE /build/engine/
COPY ${SOURCE_DIR}/src /build/engine/src
COPY ${SOURCE_DIR}/backend/pyproject.toml ${SOURCE_DIR}/backend/README.md /build/backend/
COPY ${SOURCE_DIR}/backend/app /build/backend/app
# Both packages come from the same commit, not a possibly older PyPI release.
RUN python -m pip install '/build/engine[runtime]' /build/backend && \
    python -c "from app.main import app; from agent_generator.agent_runtime import RUNTIME_VERSION; print(RUNTIME_VERSION)" && \
    rm -rf /build
COPY --from=spa-build /spa/dist /app/frontend_dist
COPY ${SOURCE_DIR}/hf/serve.py /app/
RUN groupadd -g 1000 spaceuser && useradd -m -u 1000 -g 1000 spaceuser && \
    mkdir -p /app/data && chown spaceuser:spaceuser /app/data
USER spaceuser
EXPOSE 7860
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:7860/livez', timeout=3).close()"
CMD ["python", "/app/serve.py"]
