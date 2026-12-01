FROM node:24-alpine AS base

ARG PLAUSIBLE_ENDPOINT
ARG PLAUSIBLE_DOMAIN

ENV PNPM_HOME="/pnpm"
COPY --from=ghcr.io/pnpm/pnpm:12.21.0-alpine /opt/pnpm /opt/pnpm
ENV PATH="/opt/pnpm:$PNPM_HOME:$PATH"
WORKDIR /app
COPY . .

FROM base AS prod-deps
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --prod --frozen-lockfile

FROM base AS build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
# regenerate the line data so the image never ships a stale copy, and fail the build if upstream is broken
RUN pnpm updateLines
ENV PUBLIC_PLAUSIBLE_ENDPOINT=$PLAUSIBLE_ENDPOINT
ENV PUBLIC_PLAUSIBLE_DOMAIN=$PLAUSIBLE_DOMAIN
RUN pnpm run build

FROM base AS runtime
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
ENV HOST=0.0.0.0
ENV PORT=4321
EXPOSE 4321
CMD ["node", "./dist/server/entry.mjs"]