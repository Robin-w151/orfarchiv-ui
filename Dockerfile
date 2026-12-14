FROM node:24-alpine AS build

WORKDIR /app/

COPY package.json package-lock.json .npmrc /app/

RUN npm ci --ignore-scripts

COPY csp-config.js csp-script-hashes.js tailwind.config.ts tsconfig.json vite.config.ts /app/
COPY scripts/ /app/scripts/
COPY src/ /app/src/
COPY static/ /app/static/

ENV PUBLIC_APP_MODE=prod
ENV PUBLIC_ENABLE_ANALYTICS=false
ENV USE_ADAPTER_NODE=true

ARG PUBLIC_SYNC_RELAY_URL=
ARG PUBLIC_SYNC_STUN_URL=
ENV PUBLIC_SYNC_RELAY_URL=$PUBLIC_SYNC_RELAY_URL
ENV PUBLIC_SYNC_STUN_URL=$PUBLIC_SYNC_STUN_URL

RUN npx svelte-kit sync \
  && npm run build


FROM node:24-alpine AS deploy

ENV NODE_ENV=production

WORKDIR /app/

COPY package.json package-lock.json .npmrc /app/

RUN npm ci --omit=dev --ignore-scripts \
  && npm cache clean --force

COPY --from=build /app/build/ /app/

COPY --chmod=755 entrypoint.sh /app/

USER node

EXPOSE 8080
ENV PORT=8080

ENTRYPOINT ["./entrypoint.sh"]
