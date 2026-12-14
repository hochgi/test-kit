/**
 * Whether the mysql integration suites can start a Testcontainers MySQL,
 * evaluated once per test file at import for `describe.skipIf`.
 *
 * An unreachable Docker skips the suites, so `npm test` passes without Docker.
 * `TEST_KIT_REQUIRE_DOCKER=1` turns that skip into an import error. The
 * mutation and CRAP scripts set it when they score mysql: a skipped suite
 * would leave Stryker no covering tests and CRAP no coverage, and say nothing.
 */
import { execSync } from 'node:child_process';

/** A loaded Docker Desktop can take seconds; a stopped daemon or a missing binary fails at once. */
const DOCKER_INFO_TIMEOUT_MS = 30_000;

const REQUIRE_DOCKER = 'TEST_KIT_REQUIRE_DOCKER';

function dockerReachable(): boolean {
    try {
        execSync('docker info', { stdio: 'ignore', timeout: DOCKER_INFO_TIMEOUT_MS });
        return true;
    } catch {
        return false;
    }
}

function probeDocker(): boolean {
    const reachable = dockerReachable();
    if (!reachable && process.env[REQUIRE_DOCKER] === '1') {
        throw new Error(
            `\`docker info\` failed or took over ${DOCKER_INFO_TIMEOUT_MS / 1000} s, and ${REQUIRE_DOCKER}=1 ` +
                'forbids skipping the mysql integration suites. Start Docker, or unset the variable to skip them.',
        );
    }
    return reachable;
}

export const hasDocker = probeDocker();
