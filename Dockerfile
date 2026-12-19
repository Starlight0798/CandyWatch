FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS frontend
WORKDIR /web
COPY web/package*.json ./
RUN npm ci
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md /
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.26.12-bookworm AS builder
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
COPY --from=frontend /web/dist ./web/dist
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=linux GOARCH=$TARGETARCH go build -trimpath -ldflags='-s -w' -o /candywatch . && mkdir /data

FROM scratch
LABEL org.opencontainers.image.source="https://github.com/Starlight0798/CandyWatch"
COPY --from=builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md /licenses/
COPY --from=builder /usr/share/doc/ca-certificates/copyright /licenses/ca-certificates-copyright
COPY --from=builder --chown=10001:10001 /data /data
COPY --from=builder /candywatch /candywatch
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/candywatch", "-db", "/data/candywatch.db", "-listen", ":8080"]
