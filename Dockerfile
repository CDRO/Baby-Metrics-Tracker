# syntax=docker/dockerfile:1

# ---- build: compile the Go backend into one static binary
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/babytracker .

# ---- run: nothing but the binary, the frontend files and CA certificates
FROM scratch
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=build /out/babytracker /app/babytracker
COPY frontend/ /app/frontend/
ENV LISTEN_ADDR=:8080 \
    STATIC_DIR=/app/frontend
EXPOSE 8080
USER 65532:65532
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD ["/app/babytracker", "healthcheck"]
ENTRYPOINT ["/app/babytracker"]
