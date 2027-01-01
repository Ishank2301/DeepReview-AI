FROM mcr.microsoft.com/playwright/python:v1.55.0-noble AS browser
WORKDIR /tests
RUN pip install --no-cache-dir playwright==1.55.0
COPY web-check/browser.py /tests/check.py
ENTRYPOINT ["python", "/tests/check.py"]
FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY packages/review/ packages/review/
COPY web-check/ web-check/
RUN node web-check/prepare.mjs /release

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
COPY --from=build /release/api/ api/
COPY --from=build /release/rules.db /release/index.html ./
COPY web-check/serve.cjs ./
USER node
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=4s CMD node -e "fetch('http://localhost:8080/api/health').then(r=>process.exit(r.ok?0:1))"
CMD ["node","serve.cjs"]
