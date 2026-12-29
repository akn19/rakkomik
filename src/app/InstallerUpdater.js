const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const electron = require('electron');
const { ConsoleLogger } = require('./Logger');
const { version: applicationVersion } = require('./package.json');

// the description of the installers is small; an installer is 100 MB, which may take its time, but not stand still
const DESCRIPTION_TIMEOUT = 30000;
const STALL_TIMEOUT = 60000;

// the architecture of the application and the name that its installer carries (build-app.js)
const ARCHITECTURES = { x64: 'amd64', arm64: 'arm64' };

// what a description must say it is (scripts/windows-update.js): the key signs the web part as well
const DESCRIPTION_TYPE = 'rakkomik-windows-installers';

// Setup shows its progress and asks nothing; UPDATE makes it start the application again (build-app.js, [Run])
const SETUP_ARGUMENTS = [
    '/SILENT',
    '/SUPPRESSMSGBOXES',
    '/NORESTART',
    '/SP-',
    '/CLOSEAPPLICATIONS',
    '/UPDATE=yes',
];

function isNewer(version, than) {
    const [a, b] = [version, than].map((text) => text.split('.').map(Number));
    const index = a.findIndex((number, position) => number !== b[position]);
    return index > -1 && a[index] > b[index];
}

/**
 * Updates of the application itself on Windows, for the menu: the newest release says in a signed description which
 * version it has and which installers belong to it. The installer is downloaded, compared with the description, and
 * run: it replaces the application and starts it again. Only an application that the installer put there can do it: the
 * portable one is a folder that the user unpacked, and the packages of the other systems are updated by their tools.
 */
module.exports = class InstallerUpdater {
    /**
     * @param {object} options
     * @param {string} options.url the description of the installers of the newest release
     * @param {string} options.publicKey the key that the signature of the description is verified with
     * @param {boolean} options.isPortable
     * @param {boolean} options.isDisabled whether the updates are switched off
     * @param {function()} options.quit ends the application, so that its files can be replaced
     * @param {Logger} [logger]
     */
    constructor({ url, publicKey, isPortable, isDisabled, quit }, logger) {
        this._logger = logger || new ConsoleLogger(ConsoleLogger.LEVEL.Warn);
        this._url = url;
        this._publicKey = publicKey;
        this._isPortable = isPortable;
        this._isDisabled = isDisabled;
        this._quit = quit;
        this._download = null;
        // the installer that was downloaded and verified: its `version`, `file`, `size` and `sha256`
        this._ready = null;
    }

    register() {
        electron.ipcMain.handle('rakkomik:installer:current', () =>
            this.isSupported ? applicationVersion : null,
        );
        electron.ipcMain.handle('rakkomik:installer:check', () => this._check());
        electron.ipcMain.handle('rakkomik:installer:apply', (event) => this._apply(event.sender));
        electron.ipcMain.handle('rakkomik:installer:restart', () => this._install());
    }

    /**
     * Whether the installer put the application where it is (it leaves its uninstaller next to the executable).
     */
    get isSupported() {
        return (
            process.platform === 'win32' &&
            !this._isPortable &&
            Object.hasOwn(ARCHITECTURES, process.arch) &&
            fs.existsSync(path.join(path.dirname(electron.app.getPath('exe')), 'unins000.exe'))
        );
    }

    get _directory() {
        return path.join(electron.app.getPath('temp'), 'rakkomik-update');
    }

    /**
     * @returns {Promise<{ version: string, url: string, size: number, sha256: string }>} the newest version and the
     *   installer of it for this architecture
     */
    async _describe() {
        const response = await fetch(this._url, {
            redirect: 'follow',
            signal: AbortSignal.timeout(DESCRIPTION_TIMEOUT),
        });
        if (response.status !== 200) {
            throw new Error('Status: ' + response.status);
        }
        const { description, signature } = await response.json();
        const valid = crypto.verify(
            'sha256',
            Buffer.from(String(description)),
            this._publicKey,
            Buffer.from(String(signature), 'hex'),
        );
        if (!valid) {
            throw new Error('The signature of the update does not match');
        }
        const { type, version, installers } = JSON.parse(description);
        const installer = installers && installers[ARCHITECTURES[process.arch]];
        if (type !== DESCRIPTION_TYPE || !/^\d+\.\d+\.\d+$/.test(version) || !installer) {
            throw new Error('The update has no installer for this computer');
        }
        return { version, ...installer };
    }

    async _check() {
        if (this._isDisabled || !this.isSupported) {
            return { disabled: true, available: false };
        }
        // what an earlier update left behind; the installer that just started this application may still hold it
        if (!this._download && !this._ready) {
            await fs.promises
                .rm(this._directory, { recursive: true, force: true })
                .catch(() => undefined);
        }
        try {
            const { version } = await this._describe();
            return {
                disabled: false,
                available: isNewer(version, applicationVersion),
                current: applicationVersion,
                latest: version,
            };
        } catch (error) {
            this._logger.warn('The newest release could not be asked for', error);
            return { error: error && error.message ? error.message : String(error) };
        }
    }

    /**
     * Download the newest installer and verify it. Its steps go to the window as `installer-progress`, in the form of
     * those of the web part (Updater.updateCache).
     */
    _apply(sender) {
        // one download at a time: a second request gets the outcome of the running one
        if (!this._download) {
            const report = (step) => {
                if (!sender.isDestroyed()) {
                    sender.send('installer-progress', step);
                }
            };
            this._download = this._fetchInstaller(report)
                .catch((error) => {
                    this._logger.error('The installer could not be downloaded!', error);
                    return { stage: 'failed', message: error.message };
                })
                .finally(() => {
                    this._download = null;
                });
        }
        return this._download;
    }

    async _fetchInstaller(report) {
        if (this._isDisabled || !this.isSupported) {
            return { stage: 'disabled' };
        }
        report({ stage: 'checking' });
        const { version, url, size, sha256 } = await this._describe();
        // never an older one, whatever the server says is the newest
        if (!isNewer(version, applicationVersion)) {
            return { stage: 'current', version: applicationVersion };
        }
        if (this._ready && this._ready.version === version && this._ready.sha256 === sha256) {
            return { stage: 'updated', version };
        }
        this._ready = null;
        const file = path.join(this._directory, 'RakKomik-Setup.exe');
        try {
            await fs.promises.rm(this._directory, { recursive: true, force: true });
            await fs.promises.mkdir(this._directory, { recursive: true });
            await this._save(url, file, size, (received) =>
                report({ stage: 'downloading', version, received, total: size }),
            );
            report({ stage: 'verifying', version });
            await this._verify({ file, size, sha256 });
        } catch (error) {
            await fs.promises
                .rm(this._directory, { recursive: true, force: true })
                .catch(() => undefined);
            throw error;
        }
        this._ready = { version, file, size, sha256 };
        return { stage: 'updated', version };
    }

    /**
     * Download to a file, for as long as something arrives and not more than the size that the description says.
     */
    async _save(url, file, size, onProgress) {
        const abort = new AbortController();
        const stalled = () => abort.abort(new Error('The download stopped'));
        let timer = setTimeout(stalled, STALL_TIMEOUT);
        const handle = await fs.promises.open(file, 'w');
        try {
            const response = await fetch(url, { redirect: 'follow', signal: abort.signal });
            if (response.status !== 200) {
                throw new Error('Status: ' + response.status);
            }
            let received = 0;
            let percent = 0;
            onProgress(received);
            for await (const part of response.body) {
                clearTimeout(timer);
                timer = setTimeout(stalled, STALL_TIMEOUT);
                received += part.length;
                if (received > size) {
                    throw new Error('The download is larger than the installer');
                }
                await handle.writeFile(part);
                // a step for every percent, not for each of the thousands of parts
                if (Math.floor((100 * received) / size) !== percent) {
                    percent = Math.floor((100 * received) / size);
                    onProgress(received);
                }
            }
        } finally {
            clearTimeout(timer);
            abort.abort();
            await handle.close();
        }
    }

    async _verify({ file, size, sha256 }) {
        const hash = crypto.createHash('sha256');
        let read = 0;
        for await (const part of fs.createReadStream(file)) {
            hash.update(part);
            read += part.length;
        }
        if (read !== size || hash.digest('hex') !== sha256) {
            throw new Error('The installer is not the one of the release');
        }
    }

    /**
     * Run the installer that was downloaded and end the application. Setup asks Windows for the permission itself.
     * @returns {Promise<object|undefined>} the step `failed` when it did not start; the application then goes on
     */
    async _install() {
        try {
            if (!this._ready) {
                throw new Error('No installer was downloaded');
            }
            // the file waited in a folder that every program of the user can write to
            await this._verify(this._ready).catch((error) => {
                this._ready = null;
                throw error;
            });
            await new Promise((resolve, reject) => {
                const setup = childProcess.spawn(this._ready.file, SETUP_ARGUMENTS, {
                    detached: true,
                    stdio: 'ignore',
                });
                setup.once('error', reject);
                setup.once('spawn', () => {
                    setup.unref();
                    resolve();
                });
            });
        } catch (error) {
            this._logger.error('The installer could not be started!', error);
            return { stage: 'failed', message: error.message };
        }
        this._quit();
        return undefined;
    }
};
