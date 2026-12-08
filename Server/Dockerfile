FROM debian:bookworm-slim AS engine

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl
RUN curl --fail --location --silent --show-error --retry 3 \
        https://github.com/official-stockfish/Stockfish/releases/download/sf_19/stockfish-linux-x86-64-universal.tar.gz \
        --output /tmp/stockfish.tar.gz \
    && echo "9defc0d4e55d49c65a6d042f3e571a39fcea499ade6dbe741b53b8c65e03611f  /tmp/stockfish.tar.gz" | sha256sum --check \
    && mkdir -p /opt/stockfish \
    && tar -xzf /tmp/stockfish.tar.gz -C /opt/stockfish \
        stockfish/stockfish-linux-x86-64-universal stockfish/Copying.txt

FROM node:24-bookworm-slim

WORKDIR /app
COPY --from=engine /opt/stockfish/stockfish/stockfish-linux-x86-64-universal /usr/local/bin/stockfish
COPY --from=engine /opt/stockfish/stockfish/Copying.txt /licenses/Stockfish-Copying.txt
COPY server.mjs /app/server.mjs

ENV STOCKFISH_PATH=/usr/local/bin/stockfish
ENV ROCHESS_BIND=0.0.0.0
USER node
EXPOSE 8765
CMD ["node", "/app/server.mjs"]
