# syntax=docker/dockerfile:1

FROM ubuntu:24.04 AS builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    cmake \
    ninja-build \
    git \
    curl \
    ca-certificates \
    python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src/cpp-worker
COPY services/cpp-worker/CMakeLists.txt ./
COPY services/cpp-worker/include ./include
COPY services/cpp-worker/src ./src
COPY services/cpp-worker/tests ./tests

RUN cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release && \
    cmake --build build -j && \
    ctest --test-dir build --output-on-failure && \
    cmake --install build/_deps/googletest-build --prefix /opt/gtest


FROM ubuntu:24.04 AS runtime

ARG WORKER_UID=10001
ARG WORKER_GID=10001

COPY --from=ghcr.io/astral-sh/uv:0.6 /uv /uvx /usr/local/bin/

RUN apt-get update && apt-get install -y --no-install-recommends \
    g++ \
    make \
    cmake \
    ninja-build \
    git \
    ca-certificates \
    python3 \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd --gid "${WORKER_GID}" worker && \
    useradd --uid "${WORKER_UID}" --gid "${WORKER_GID}" --create-home --shell /usr/sbin/nologin worker

COPY --from=builder /src/cpp-worker/build/worker_daemon /usr/local/bin/worker_daemon
COPY --from=builder /opt/gtest/ /usr/local/
RUN chmod 0755 /usr/local/bin/worker_daemon

WORKDIR /workspaces
COPY challenges/ /workspaces/

RUN for dir in /workspaces/*/; do \
      [ -d "$dir" ] || continue; \
      cd "$dir"; \
      rm -rf verification canonical.patch rubric.json; \
      printf '.venv/\n__pycache__/\n.pytest_cache/\n' >> .gitignore; \
      git init -q; \
      git config user.name "CodeForge"; \
      git config user.email "worker@codeforge.local"; \
      git add -A; \
      git commit -q -m "Baseline challenge state"; \
      if [ -f pyproject.toml ]; then \
        uv venv .venv; \
        uv sync --frozen; \
      fi; \
      chown -R "${WORKER_UID}:${WORKER_GID}" "$dir"; \
      if [ -d .venv ]; then \
        chown -R "0:${WORKER_GID}" .venv; \
        chmod -R a-w .venv; \
      fi; \
    done && rm -rf /root/.cache/uv

ENV CODEFORGE_WORKSPACES_ROOT=/workspaces \
    CODEFORGE_CGROUP_ROOT=/sys/fs/cgroup/codeforge \
    CODEFORGE_WORKER_NAME=codeforge_cpp20 \
    CODEFORGE_TIMEOUT_MS=25000 \
    CODEFORGE_MAX_MEMORY_BYTES=536870912 \
    CODEFORGE_MAX_PIDS=96 \
    CODEFORGE_MASK_HIDDEN_OUTPUT=true \
    UV_OFFLINE=1 \
    UV_NO_SYNC=1 \
    UV_CACHE_DIR=/tmp/uv-cache \
    PYTHONDONTWRITEBYTECODE=1 \
    HOME=/tmp

USER worker
WORKDIR /workspaces

ENTRYPOINT ["/usr/local/bin/worker_daemon"]
