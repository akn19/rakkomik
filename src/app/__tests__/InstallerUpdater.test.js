// Updates of the application with its Windows installer. The description of a release is made by the script of the release
// workflow (scripts/windows-update.js) with a key of the test, so both sides of the format are the real ones; the network
// is a table of answers, and the installer is a file that is never run (spawn only records it).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { mockModule } = require('./support/mockRequire');

const paths = {};
const electron = mockModule('electron', () => ({
    ipcMain: { handle: vi.fn() },
    app: { getPath: (name) => paths[name] },
}));
const InstallerUpdater = require('../InstallerUpdater');
const { describe: describeInstallers } = require('../../../scripts/windows-update');
const { version: CURRENT } = require('../package.json');

const PASSPHRASE = 'secret';
const { publicKey: PUBLIC_KEY, privateKey: PRIVATE_KEY } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: {
        type: 'pkcs8',
        format: 'pem',
        cipher: 'aes-256-cbc',
        passphrase: PASSPHRASE,
    },
});
const URL_OF_DESCRIPTION = 'https://example.org/latest/download/windows-update.json';
const NEWER = '999.0.0';
const real = { platform: process.platform, arch: process.arch };

let folder = null;
let answers = null;
let setup = null;

const host = (platform, arch) => {
    Object.defineProperty(process, 'platform', { value: platform });
    Object.defineProperty(process, 'arch', { value: arch });
};

// the installers of a release, and its description made by the workflow, as answers of the network
async function release(version = NEWER, content = (name) => `installer ${name}`) {
    const files = path.join(folder, 'release');
    fs.mkdirSync(files, { recursive: true });
    for (const architecture of ['amd64', 'arm64']) {
        const name = `rakkomik_${version}_windows-setup_${architecture}.exe`;
        fs.writeFileSync(path.join(files, name), content(architecture));
        answers[`https://github.com/me/app/releases/download/v${version}/${name}`] = () =>
            new Response(fs.readFileSync(path.join(files, name)));
    }
    const file = await describeInstallers(version, files, {
        repository: 'me/app',
        privateKey: PRIVATE_KEY,
        passphrase: PASSPHRASE,
    });
    answers[URL_OF_DESCRIPTION] = () => new Response(fs.readFileSync(file));
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function create(options = {}) {
    const handlers = {};
    electron.ipcMain.handle.mockReset();
    electron.ipcMain.handle.mockImplementation((channel, handler) => (handlers[channel] = handler));
    const quit = vi.fn();
    const logger = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
    new InstallerUpdater(
        {
            url: URL_OF_DESCRIPTION,
            publicKey: PUBLIC_KEY,
            isPortable: false,
            isDisabled: false,
            quit,
            ...options,
        },
        logger,
    ).register();
    const sender = { send: vi.fn(), isDestroyed: vi.fn(() => false) };
    const call = (name) => handlers[`rakkomik:installer:${name}`]({ sender });
    const stages = () => sender.send.mock.calls.map(([, step]) => step.stage);
    return { call, handlers, quit, sender, stages, logger };
}

const downloaded = () => path.join(paths.temp, 'rakkomik-update', 'RakKomik-Setup.exe');

beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rakkomik-installer-'));
    paths.exe = path.join(folder, 'app', 'rakkomik.exe');
    paths.temp = path.join(folder, 'temp');
    fs.mkdirSync(path.join(folder, 'app'));
    fs.mkdirSync(paths.temp);
    fs.writeFileSync(path.join(folder, 'app', 'unins000.exe'), '');
    host('win32', 'x64');
    answers = {};
    vi.stubGlobal(
        'fetch',
        vi.fn(async (url) => (answers[url] ? answers[url]() : new Response('no', { status: 404 }))),
    );
    setup = Object.assign(new EventEmitter(), { unref: vi.fn() });
    vi.spyOn(childProcess, 'spawn').mockImplementation(() => {
        queueMicrotask(() => setup.emit('spawn'));
        return setup;
    });
});

afterEach(() => {
    host(real.platform, real.arch);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(folder, { recursive: true, force: true });
});

describe('where the application can update itself', () => {
    it('should be the folder that its installer made', async () => {
        expect(await create().call('current')).toBe(CURRENT);
    });

    it.each([
        ['on Linux', () => host('linux', 'x64'), {}],
        ['on macOS', () => host('darwin', 'arm64'), {}],
        ['on an architecture without an installer', () => host('win32', 'ia32'), {}],
        ['for the portable one', () => undefined, { isPortable: true }],
        [
            'for a folder without the uninstaller',
            () => fs.rmSync(path.join(folder, 'app', 'unins000.exe')),
            {},
        ],
    ])('should not be %s: nothing is asked or downloaded', async (name, prepare, options) => {
        await release();
        prepare();
        const { call } = create(options);
        expect(await call('current')).toBeNull();
        expect(await call('check')).toEqual({ disabled: true, available: false });
        expect(await call('apply')).toEqual({ stage: 'disabled' });
        expect(fetch).not.toHaveBeenCalled();
    });

    it('should ask for nothing when the updates are switched off', async () => {
        const { call } = create({ isDisabled: true });
        expect(await call('check')).toEqual({ disabled: true, available: false });
        expect(await call('apply')).toEqual({ stage: 'disabled' });
        expect(fetch).not.toHaveBeenCalled();
    });
});

describe('looking for a newer version', () => {
    const [major, minor, patch] = CURRENT.split('.').map(Number);

    it.each([
        [`${major}.${minor}.${patch + 1}`, true],
        [`${major}.${minor + 10}.0`, true],
        [`${major + 1}.0.0`, true],
        [CURRENT, false],
        ['0.99.99', false],
    ])('should compare the numbers of the version %s: %s', async (version, available) => {
        await release(version);
        expect(await create().call('check')).toEqual({
            disabled: false,
            available,
            current: CURRENT,
            latest: version,
        });
    });

    it('should say why the release could not be asked for', async () => {
        expect(await create().call('check')).toEqual({ error: 'Status: 404' });
    });

    it('should refuse a description that another key signed, or that was changed after it was signed', async () => {
        const { description, signature } = await release();
        const answer = (body) => (answers[URL_OF_DESCRIPTION] = () => Response.json(body));
        answer({ description: description.replace(NEWER, '999.0.1'), signature });
        expect(await create().call('check')).toEqual({
            error: 'The signature of the update does not match',
        });
        answer({ description });
        expect((await create().call('check')).error).toMatch(/signature/);
    });

    it('should refuse something else that the key signed', async () => {
        const sign = (value) => {
            const description = JSON.stringify(value);
            const signature = crypto
                .sign('sha256', Buffer.from(description), {
                    key: PRIVATE_KEY,
                    passphrase: PASSPHRASE,
                })
                .toString('hex');
            answers[URL_OF_DESCRIPTION] = () => Response.json({ description, signature });
        };
        const installers = { amd64: { url: 'x', size: 1, sha256: 'x' } };
        for (const value of [
            { version: NEWER, installers },
            { type: 'rakkomik-windows-installers', version: 'newest', installers },
            { type: 'rakkomik-windows-installers', version: NEWER, installers: {} },
        ]) {
            sign(value);
            expect((await create().call('check')).error).toMatch(/no installer for this computer/);
        }
    });

    it('should remove the installer that an earlier update left', async () => {
        await release();
        fs.mkdirSync(path.dirname(downloaded()));
        fs.writeFileSync(downloaded(), 'old');
        await create().call('check');
        expect(fs.existsSync(path.dirname(downloaded()))).toBe(false);
    });
});

describe('downloading the installer', () => {
    it.each([
        ['x64', 'amd64'],
        ['arm64', 'arm64'],
    ])('should save the one of %s and tell its steps', async (arch, name) => {
        host('win32', arch);
        await release();
        const { call, sender, stages } = create();
        expect(await call('apply')).toEqual({ stage: 'updated', version: NEWER });
        expect(fs.readFileSync(downloaded(), 'utf8')).toBe(`installer ${name}`);
        expect([...new Set(stages())]).toEqual(['checking', 'downloading', 'verifying']);
        expect(sender.send.mock.calls.every(([channel]) => channel === 'installer-progress')).toBe(
            true,
        );
        const size = `installer ${name}`.length;
        expect(sender.send).toHaveBeenCalledWith('installer-progress', {
            stage: 'downloading',
            version: NEWER,
            received: size,
            total: size,
        });
    });

    it('should not download an older version, whatever the server calls the newest', async () => {
        await release('0.0.1');
        expect(await create().call('apply')).toEqual({ stage: 'current', version: CURRENT });
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['has other bytes', 'installer AMD64', 'The installer is not the one of the release'],
        ['is shorter', 'installer', 'The installer is not the one of the release'],
        ['is larger', 'installer amd64 and more', 'The download is larger than the installer'],
    ])('should throw a file away that %s', async (name, content, message) => {
        await release();
        const url = Object.keys(answers).find((address) => address.endsWith('_amd64.exe'));
        answers[url] = () => new Response(content);
        const { call } = create();
        expect(await call('apply')).toEqual({ stage: 'failed', message });
        expect(fs.existsSync(path.dirname(downloaded()))).toBe(false);
        expect((await call('restart')).stage).toBe('failed');
        expect(childProcess.spawn).not.toHaveBeenCalled();
    });

    it('should download once for two requests, and not again for the version that is there', async () => {
        await release();
        const { call } = create();
        const outcomes = await Promise.all([call('apply'), call('apply')]);
        expect(outcomes[0]).toEqual(outcomes[1]);
        expect(fetch).toHaveBeenCalledTimes(2);
        await call('check');
        expect(fs.existsSync(downloaded())).toBe(true);
        expect(await call('apply')).toEqual({ stage: 'updated', version: NEWER });
        // the descriptions only
        expect(fetch).toHaveBeenCalledTimes(4);
    });

    it('should give up when nothing arrives any more', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            await release();
            const url = Object.keys(answers).find((address) => address.endsWith('_amd64.exe'));
            const requested = Promise.withResolvers();
            fetch.mockImplementation((address, { signal }) => {
                if (address !== url) {
                    return Promise.resolve(answers[address]());
                }
                requested.resolve();
                return new Promise((resolve, reject) => {
                    signal.addEventListener('abort', () => reject(signal.reason));
                });
            });
            const outcome = create().call('apply');
            await requested.promise;
            vi.advanceTimersByTime(60000);
            expect(await outcome).toEqual({ stage: 'failed', message: 'The download stopped' });
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('installing', () => {
    it('should run the installer apart from the application, let it start the application again, and quit', async () => {
        await release();
        const { call, quit } = create();
        await call('apply');
        expect(await call('restart')).toBeUndefined();
        expect(childProcess.spawn).toHaveBeenCalledExactlyOnceWith(
            downloaded(),
            [
                '/SILENT',
                '/SUPPRESSMSGBOXES',
                '/NORESTART',
                '/SP-',
                '/CLOSEAPPLICATIONS',
                '/UPDATE=yes',
            ],
            { detached: true, stdio: 'ignore' },
        );
        expect(setup.unref).toHaveBeenCalledTimes(1);
        expect(quit).toHaveBeenCalledTimes(1);
    });

    it('should not run a file that was changed after the download', async () => {
        await release();
        const { call, quit } = create();
        await call('apply');
        fs.writeFileSync(downloaded(), 'installer AMD64');
        expect(await call('restart')).toEqual({
            stage: 'failed',
            message: 'The installer is not the one of the release',
        });
        expect(childProcess.spawn).not.toHaveBeenCalled();
        expect(quit).not.toHaveBeenCalled();
    });

    it('should stay open when the installer cannot be started', async () => {
        await release();
        const { call, quit } = create();
        await call('apply');
        childProcess.spawn.mockImplementation(() => {
            queueMicrotask(() => setup.emit('error', new Error('spawn EACCES')));
            return setup;
        });
        expect(await call('restart')).toEqual({ stage: 'failed', message: 'spawn EACCES' });
        expect(quit).not.toHaveBeenCalled();
    });
});

describe('the description of the release workflow', () => {
    it.each([
        ['a version of another form', 'v1.0.0', {}, /not of the form/],
        ['no key', NEWER, { privateKey: undefined }, /RAKKOMIK_PRIVATE_KEY/],
        ['no installers', NEWER, {}, /ENOENT/],
    ])('should fail for %s', async (name, version, options, message) => {
        await expect(
            describeInstallers(version, folder, {
                repository: 'me/app',
                privateKey: PRIVATE_KEY,
                passphrase: PASSPHRASE,
                ...options,
            }),
        ).rejects.toThrow(message);
    });
});
