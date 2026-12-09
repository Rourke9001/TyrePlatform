# The image caj-migrate-<env> runs: the commit's migrations and the entry
# that decides what the job logs (ADR-0028, TYRE-434). Built with db as its
# context, so nothing outside these two COPY lines enters it. The pin moves
# with docker-compose.yml's and ci.yml's in one Renovate PR.
FROM migrate/migrate:v4.20.1@sha256:76cc2074cb6642631f34a898ced71e6aeaa6b1a4d78c4daa743275a22e0c5be7
COPY migrations/ /migrations/
COPY --chmod=755 migrate-entry.sh /migrate-entry.sh
ENTRYPOINT ["/migrate-entry.sh"]
