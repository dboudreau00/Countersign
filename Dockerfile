# The page and the answer engine in one small image. compose.yaml runs it with safe defaults.
FROM node:24-alpine
WORKDIR /app
COPY index.html engine.js server.js LICENSE ./
# the page's libraries are fetched once, checked against their SHA-384, and served from here
RUN node server.js --fetch-libs && mkdir -p /data/kb && chown -R node:node /data
ENV HOST=0.0.0.0 PORT=8790 KB_DIR=/data/kb DATA_FILE=/data/countersign-data.json
USER node
VOLUME /data
EXPOSE 8790
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.js"]
