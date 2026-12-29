// The scripts of the DEB and the RPM really run here, in a folder that stands for the root of the system and in the order in
// which dpkg and rpm run them: the command of the application (the link /usr/bin/rakkomik) has to be there after an
// installation and an upgrade, and gone after a removal. The packages themselves are installed, upgraded and removed by
// the workflow that builds them (scripts/test-linux-package.sh).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ElectronPackagerLinux } = require('../../../build-app');
const config = require('../../../build-app.config');

const LINK = '/usr/bin/rakkomik';
const BINARY = '/usr/lib/rakkomik/rakkomik';

// the scripts of the packages up to 1.6.0, which run when such a package is replaced
const OLD = {
    create: `if [ ! -f ${LINK} ] ; then ln -s ${BINARY} ${LINK} ; fi`,
    remove: `if [ -f ${LINK} ] ; then rm -f ${LINK} ; fi`,
};
const OLD_RPM = { '%post': OLD.create, '%postun': OLD.remove, '%posttrans': '' };
const OLD_DEB = { postinst: OLD.create, postrm: OLD.remove };

// the paths of the system have forward slashes, and Windows builds none of these packages
describe.skipIf(process.platform === 'win32')('the command of the application', () => {
    let root = null;
    let rpm = null;
    let deb = null;

    beforeEach(async () => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'rakkomik-root-'));
        fs.mkdirSync(path.join(root, 'usr', 'bin'), { recursive: true });
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        const packager = new ElectronPackagerLinux(config);
        packager._architecture = packager.architectures['64'];
        const saved = {};
        packager._saveFile = (file, content) => (saved[path.basename(file)] = content);
        packager._executeCommand = async () => '';
        packager._createPostScript('postinst');
        packager._createPostScript('postrm');
        await packager._createSpecsRPM();
        deb = saved;
        const lines = saved['specfile.spec'].split('\n');
        const section = (name) => {
            const rest = lines.slice(lines.indexOf(name) + 1);
            const end = rest.findIndex((line) => line.startsWith('%'));
            return rest.slice(0, end < 0 ? undefined : end).join('\n');
        };
        rpm = Object.fromEntries(
            ['%post', '%postun', '%posttrans'].map((name) => [name, section(name)]),
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(root, { recursive: true, force: true });
    });

    const run = (script, ...args) =>
        execFileSync('/bin/sh', [
            '-ec',
            script.replaceAll('/usr/', `${root}/usr/`),
            'script',
            ...args,
        ]);
    const unpack = () => {
        fs.mkdirSync(path.dirname(root + BINARY), { recursive: true });
        fs.writeFileSync(root + BINARY, '');
    };
    const removeFiles = () => fs.rmSync(path.dirname(root + BINARY), { recursive: true });
    const works = () => fs.existsSync(root + LINK);
    // also a link that leads nowhere is still there
    const isGone = () => fs.readdirSync(path.join(root, 'usr', 'bin')).length === 0;

    // https://rpm-packaging-guide.github.io/#triggers-and-scriptlets: the argument is the number of versions that stay
    const RPM = {
        install: (scripts) => {
            unpack();
            run(scripts['%post'], '1');
            run(scripts['%posttrans'], '1');
        },
        upgrade: (from, to) => {
            unpack();
            run(to['%post'], '2');
            run(from['%postun'], '1');
            run(to['%posttrans'], '2');
        },
        remove: (scripts) => {
            removeFiles();
            run(scripts['%postun'], '0');
        },
    };
    // https://www.debian.org/doc/debian-policy/ch-maintainerscripts.html
    const DEB = {
        install: (scripts) => {
            unpack();
            run(scripts.postinst, 'configure');
        },
        upgrade: (from, to) => {
            unpack();
            run(from.postrm, 'upgrade', '2.0.0');
            run(to.postinst, 'configure', '1.0.0');
        },
        remove: (scripts) => {
            removeFiles();
            run(scripts.postrm, 'remove');
            run(scripts.postrm, 'purge');
        },
    };

    describe.each([
        ['RPM', RPM, () => rpm, OLD_RPM],
        ['DEB', DEB, () => deb, OLD_DEB],
    ])('of the %s', (name, tool, current, old) => {
        it('should be there after the installation and after every upgrade, and gone after the removal', () => {
            tool.install(current());
            expect(works()).toBe(true);
            tool.upgrade(current(), current());
            expect(works()).toBe(true);
            tool.upgrade(current(), current());
            expect(works()).toBe(true);
            tool.remove(current());
            expect(isGone()).toBe(true);
        });

        it('should be there after the upgrade from a version up to 1.6.0', () => {
            tool.install(old);
            tool.upgrade(old, current());
            expect(works()).toBe(true);
        });

        it('should come back for an installation that an earlier upgrade took it from', () => {
            tool.install(old);
            fs.rmSync(root + LINK);
            tool.upgrade(old, current());
            expect(works()).toBe(true);
        });

        it('should replace a link that leads nowhere, which the removal of a version up to 1.6.0 leaves', () => {
            tool.install(old);
            tool.remove(old);
            expect(isGone()).toBe(false);
            tool.install(current());
            expect(works()).toBe(true);
        });
    });

    it('should not touch a program of that name that is not the link', () => {
        fs.writeFileSync(root + LINK, 'another program');
        RPM.install(rpm);
        RPM.remove(rpm);
        DEB.install(deb);
        DEB.remove(deb);
        expect(fs.readFileSync(root + LINK, 'utf8')).toBe('another program');
    });

    it('should show the fault of the versions up to 1.6.0: an RPM upgrade lost the command', () => {
        RPM.install(OLD_RPM);
        RPM.upgrade(OLD_RPM, OLD_RPM);
        expect(works()).toBe(false);
    });
});
