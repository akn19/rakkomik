/**
 * Describes the Windows installers of a release for the applications that are installed (src/app/InstallerUpdater.js):
 *
 *   node scripts/windows-update.js <version> <folder>
 *
 * reads `rakkomik_<version>_windows-setup_<architecture>.exe` in the folder and writes `windows-update.json` next to
 * them, with the version and the address, the size and the SHA-256 of each. The description is signed with the key of the
 * web part (RAKKOMIK_PRIVATE_KEY and RAKKOMIK_PASSPHRASE, see deploy-web.js), because the installers carry no
 * certificate: the application installs nothing else. release.yml runs it and attaches the file to the release.
 */
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');

const FILE = 'windows-update.json';
const ARCHITECTURES = ['amd64', 'arm64'];

async function describe(version, folder, { repository, privateKey, passphrase }) {
    if (!/^\d+\.\d+\.\d+$/.test(version || '')) {
        throw new Error(`The version "${version}" is not of the form X.Y.Z!`);
    }
    if (!repository || !privateKey || !passphrase) {
        throw new Error(
            'GITHUB_REPOSITORY, RAKKOMIK_PRIVATE_KEY and RAKKOMIK_PASSPHRASE are needed to describe the installers!',
        );
    }
    const installers = {};
    for (const architecture of ARCHITECTURES) {
        const name = `rakkomik_${version}_windows-setup_${architecture}.exe`;
        const hash = crypto.createHash('sha256');
        let size = 0;
        for await (const part of fs.createReadStream(path.join(folder, name))) {
            hash.update(part);
            size += part.length;
        }
        installers[architecture] = {
            url: `https://github.com/${repository}/releases/download/v${version}/${name}`,
            size,
            sha256: hash.digest('hex'),
        };
    }
    const description = JSON.stringify({
        type: 'rakkomik-windows-installers',
        version,
        installers,
    });
    const signature = crypto
        .sign('sha256', Buffer.from(description), { key: privateKey, passphrase })
        .toString('hex');
    const file = path.join(folder, FILE);
    await fs.promises.writeFile(file, JSON.stringify({ description, signature }));
    return file;
}

module.exports = { describe };

if (require.main === module) {
    const [version, folder] = process.argv.slice(2);
    describe(version, folder || '.', {
        repository: process.env.GITHUB_REPOSITORY,
        privateKey: process.env.RAKKOMIK_PRIVATE_KEY,
        passphrase: process.env.RAKKOMIK_PASSPHRASE,
    }).then(
        (file) => console.log(`Wrote ${file}`),
        (error) => {
            console.error(error);
            process.exitCode = 1;
        },
    );
}
