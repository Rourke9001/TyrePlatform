FROM golang:1.27-alpine@sha256:d200d2dd76b03a99b52651fd1325aff7dcd35422c35c01bac56571b0507f3deb AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG BUILD_SHA=dev
ARG SCHEMA_HEAD=
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.buildSHA=${BUILD_SHA} -X main.schemaHead=${SCHEMA_HEAD}" -o /out/api ./cmd/api
RUN CGO_ENABLED=0 go build -tags devheader -trimpath -ldflags='-s -w' -o /tmp/control ./cmd/api \
 && sh scripts/check-release-binary.sh /out/api /tmp/control

FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab
COPY --from=build /out/api /api
ENV PORT=8080
EXPOSE 8080
USER nonroot
ENTRYPOINT ["/api"]
