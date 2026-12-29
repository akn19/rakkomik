// Updates from the menu, through the shell of the application (src/app): of the web part (connectors and user interface,
// UpdateBridge) and, where the Windows installer put it, of the application itself (InstallerUpdater). An older shell
// has only the first or none: it installs an update of the web part when the application starts.

const shell = () => (typeof window !== 'undefined' ? window.hakuneko : undefined);

/**
 * One of the two kinds of updates.
 * @param {string} name of its calls on the bridge of the shell
 * @param {string} channel its steps arrive on
 */
function updatesOf(name, channel) {
    const listeners = new Set();
    let subscribed = null;
    return {
        /** Whether the shell can look for an update and install it while the application runs. */
        isSupported() {
            const bridge = shell();
            return !!(bridge && bridge[name] && typeof bridge.on === 'function');
        },
        /** @returns {Promise<string|null>} the version that is installed */
        current: () => shell()[name].current(),
        /** @returns {Promise<{ disabled: boolean, available: boolean, current?: string, latest?: string, error?: string }>} */
        check: () => shell()[name].check(),
        /**
         * Download and verify the newest version (the web part is installed with that).
         * @param {function(object)} onStep told every step (see Updater.updateCache of src/app)
         * @returns {Promise<object>} the last step: `updated`, `current`, `disabled` or `failed`
         */
        async apply(onStep) {
            const bridge = shell();
            // the steps arrive as events, and the bridge cannot unsubscribe: it is subscribed once
            if (subscribed !== bridge) {
                bridge.on(channel, (step) => listeners.forEach((listener) => listener(step)));
                subscribed = bridge;
            }
            listeners.add(onStep);
            try {
                return await bridge[name].apply();
            } finally {
                listeners.delete(onStep);
            }
        },
        /** Reload the window onto the new web part, or run the installer, which closes and starts the application. */
        restart: () => shell()[name].restart(),
    };
}

export const webPartUpdates = updatesOf('update', 'update-progress');
export const applicationUpdates = updatesOf('installer', 'installer-progress');

/**
 * The newer version of the application that can be installed from the menu, if there is one.
 * @returns {Promise<string|null>}
 */
export async function newerApplication() {
    if (!applicationUpdates.isSupported()) {
        return null;
    }
    const answer = await applicationUpdates.check();
    return answer.available ? answer.latest : null;
}

/**
 * The name of a web part for people: a web part is named after the time of its build, in base 36 (deploy-web.js).
 * @param {string} [version]
 * @returns {string}
 */
export function describeWebPart(version) {
    const time = /^[0-9A-Z]+$/i.test(version || '') ? parseInt(version, 36) : NaN;
    if (time > Date.UTC(2015, 0) && time < Date.UTC(2100, 0)) {
        return new Date(time).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    }
    return version || 'unknown';
}

export function megabytes(bytes) {
    return (bytes / 1048576).toFixed(1) + ' MB';
}
