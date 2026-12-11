import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';
import { base64ToBytes } from '../engine/Crypto.mjs';

// The helpers of a script that runs in a page of the website (see `_runInPage`). `api(endpoint, init)` asks the API the
// way the website does: with the visit token that the website gives its pages (header X-WM-Visit, fetched again when the
// API says that it is no longer valid) and the login, if there is one, two requests a second (keiyoushi: rateLimit(2)).
// A token answers about 40 requests and then 429 until it expires, so a 429 gets a new token once; only a 429 for the new
// one is the limit of the website. `image(url)` reads an image as base64. A response that is the check of Cloudflare
// stops the script as `challenged`.
const PAGE_HELPERS = `
    const challenged = (response) => {
        if (response.headers.get('cf-mitigated') === 'challenge') {
            throw Object.assign(new Error('The check of the website has not been passed'), { challenged: true });
        }
    };
    let visit;
    let lastCall = 0;
    const pace = async () => {
        const wait = lastCall + apiPace - Date.now();
        if (wait > 0) {
            await new Promise((resolve) => setTimeout(resolve, wait));
        }
        lastCall = Date.now();
    };
    const visitToken = async () => {
        const response = await fetch('/api/visit-token');
        challenged(response);
        const { token } = await response.json();
        return token;
    };
    const api = async (endpoint, init = {}, retries = 2, freshToken = true) => {
        await pace();
        visit = visit || (await visitToken());
        const headers = { ...init.headers, 'X-WM-Visit': visit };
        if (authorization) {
            headers.Authorization = authorization;
        }
        const response = await fetch('/api/' + endpoint, { ...init, headers });
        challenged(response);
        // the token has answered its requests: a new one goes on
        if (response.status === 429 && freshToken) {
            visit = undefined;
            return api(endpoint, init, retries, false);
        }
        // the website limits the requests of a visitor (the list of the comics above all), for up to an hour
        if (response.status === 429) {
            const minutes = Math.ceil(Number(response.headers.get('retry-after')) / 60);
            throw Object.assign(
                new Error('WestManga limits the requests, try again ' + (minutes > 0 ? 'in ' + minutes + ' minutes' : 'later')),
                { limited: true },
            );
        }
        const expired = response.headers.has('X-WM-Visit-Error');
        if (retries > 0 && (expired || response.status >= 500)) {
            visit = expired ? undefined : visit;
            await new Promise((resolve) => setTimeout(resolve, 1000));
            return api(endpoint, init, retries - 1, freshToken);
        }
        const data = await response.json().catch(() => undefined);
        if (!response.ok) {
            const message = data && data.message ? ' - ' + data.message : '';
            throw new Error('Failed to receive content from "' + response.url + '" (status: ' + response.status + ')' + message);
        }
        return data;
    };
    const image = async (url) => {
        const response = await fetch(url);
        challenged(response);
        if (!response.ok) {
            throw new Error('Failed to receive content from "' + url + '" (status: ' + response.status + ')');
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        let binary = '';
        for (let index = 0; index < bytes.length; index += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
        }
        return { type: response.headers.get('content-type'), base64: btoa(binary) };
    };
`;

export default class WestManga extends Connector {
    constructor() {
        super();
        super.id = 'westmanga';
        super.label = 'WestManga';
        // the page of the website that names its current domain, and the pattern of its domains (see engine/DomainHub.mjs)
        this.hub = {
            url: 'https://westmanga.site/',
            domains: /^https:\/\/v\d+\.westmanga\.[a-z]+$/,
        };
        this.tags = ['manga', 'manhua', 'manhwa', 'indonesian'];

        this.config = {
            url: {
                label: 'URL',
                description: `This website changes its domain regularly.\nThis is the default URL which can also be manually set by the user.`,
                input: 'text',
                value: 'https://v1.westmanga.my',
            },
            username: {
                label: 'Email',
                description: 'Email akun WestManga kamu untuk mengakses konten mature.',
                input: 'text',
                value: '',
            },
            password: {
                label: 'Password',
                description: 'Password akun WestManga kamu.',
                input: 'password',
                value: '',
            },
        };

        this.token = undefined;
        this._credentials = undefined;
        // the time between two requests of the API [ms]: two a second (keiyoushi: rateLimit(2))
        this.apiPace = 500;

        // Memicu proses login saat HakuNeko dimuat atau saat pengaturan disimpan
        Engine.Settings.addEventListener('loaded', this._onSettingsChanged.bind(this));
        Engine.Settings.addEventListener('saved', this._onSettingsChanged.bind(this));
    }

    get url() {
        // an origin, without a slash at the end: the pages and the API are asked for relative to it
        return this.config.url.value.trim().replace(/\/+$/, '');
    }

    set url(value) {
        if (this.config && value) {
            this.config.url.value = value;
            Engine.Settings.save();
        }
    }

    canHandleURI(uri) {
        // the links of the earlier domains as well
        return (
            uri.origin === this.url || /^https?:\/\/v1\.westmanga\.(my|top|cc)$/.test(uri.origin)
        );
    }

    /**
     * The list of the comics, built up over the updates: the API gives 25 comics a page (some 280 pages), each with the
     * time of its latest chapter. An update of a stored list with dates reads the pages of the latest updates, up to the
     * comics that were updated before the newest one of the stored list (an hour before it), which brings the new comics
     * and the new dates. The whole list (the first update, or a stored list without dates) and the rest of a list that is
     * not complete (one that the limit of the website stopped) are read in A-Z order, two pages at a time. When the limit
     * stops an update, what arrived is kept, and the next update goes on from about where it ended.
     */
    async _getMangas() {
        const stored = await Engine.Storage.loadMangaList(this.id).catch(() => undefined);
        const known = Array.isArray(stored) ? stored : [];
        const newest = known.reduce((max, manga) => Math.max(max, manga.updated || 0), 0);
        // a list without dates is read again from the start, to get them
        const startPage = newest > 0 ? Math.max(1, Math.floor(known.length / 25) - 1) : 1;
        const { comics, total, limited } = await this._runInPage(
            `const known = new Set(${JSON.stringify(known.map((manga) => manga.id))});
            const comics = new Map();
            let total = 0;
            let limited = null;
            let stopped = false;
            // the time of the latest chapter of a comic [ms]
            const updatedOf = (comic) => {
                const chapter = (comic.lastChapters || [])[0];
                const time = chapter && chapter.updated_at && chapter.updated_at.time;
                return time ? time * 1000 : 0;
            };
            const take = (data) => {
                for (const comic of data) {
                    comics.set(comic.slug, { slug: comic.slug, title: comic.title, updated: updatedOf(comic) || null });
                }
            };
            const list = async (order, page) => {
                const { data, paginator } = await api('contents?page=' + page + '&per_page=25&type=Comic&orderBy=' + order);
                total = (paginator && paginator.total) || total;
                return { data: data || [], lastPage: (paginator && paginator.last_page) || page };
            };
            try {
                let whole = ${newest} === 0;
                if (!whole) {
                    const since = ${newest} - 60 * 60 * 1000;
                    whole = true;
                    for (let page = 1; page <= 20; page++) {
                        const { data, lastPage } = await list('Update', page);
                        take(data);
                        if (data.length === 0 || page >= lastPage || data.some((comic) => updatedOf(comic) < since)) {
                            whole = false;
                            break;
                        }
                    }
                    // a list that is short of the total goes on in A-Z order
                    const count = new Set([...known, ...comics.keys()]).size;
                    whole = whole || count < total;
                }
                if (whole) {
                    const first = await list('Az', ${startPage});
                    take(first.data);
                    let next = ${startPage} + 1;
                    const worker = async () => {
                        while (next <= first.lastPage && !stopped) {
                            const page = next++;
                            try {
                                take((await list('Az', page)).data);
                            } catch (error) {
                                stopped = true;
                                throw error;
                            }
                        }
                    };
                    await Promise.all([worker(), worker()]);
                }
            } catch (error) {
                if (!error.limited) {
                    throw error;
                }
                limited = error.message;
            }
            return { comics: [...comics.values()], total, limited };`,
            15 * 60 * 1000,
        );
        const mangas = new Map(known.map((manga) => [manga.id, manga]));
        for (const { slug, title, updated } of comics) {
            mangas.set(slug, {
                id: slug,
                title: title.replace(/bahasa indonesia/i, '').trim(),
                // the order of the list by the last update
                updated: updated || undefined,
            });
        }
        if (limited) {
            if (comics.length === 0) {
                throw new Error(limited);
            }
            console.warn(
                `${this.label}: ${mangas.size} of ${total} comics so far. ${limited} to get the rest.`,
            );
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        const {
            data: { chapters },
        } = await this.fetchAPI(`comic/${manga.id}`);
        return chapters.map(({ slug, number }) => {
            let title = number.toString().trim();
            if (!/^chapter\s+/i.test(title)) {
                title = `Chapter ${title}`;
            }
            return {
                id: slug,
                title: title,
            };
        });
    }

    async _getPages(chapter) {
        const {
            data: { images },
        } = await this.fetchAPI(`v/${chapter.id}`);
        // a link that is not absolute is on the host of the website, and only its pages get the image
        return images.map((image) => this.createConnectorURI(new URL(image, this.url).href));
    }

    async _handleConnectorURI(payload) {
        const { type, base64 } = await this._runInPage(`return image(${JSON.stringify(payload)});`);
        const data = { mimeType: type, data: base64ToBytes(base64) };
        this._applyRealMime(data);
        return data;
    }

    async _getMangaFromURI(uri) {
        const slug = uri.pathname.split('/').filter(Boolean).pop();
        const {
            data: { title },
        } = await this.fetchAPI(`comic/${slug}`);
        return new Manga(this, slug, title.replace(/bahasa indonesia/i, '').trim());
    }

    _onSettingsChanged() {
        let user = this.config.username.value;
        let pass = this.config.password.value;
        let credentials = user + pass;

        // Hanya proses login jika ada perubahan pada email/password
        if (this._credentials !== credentials) {
            this._credentials = credentials;
            this._login(user, pass)
                .then(() => {
                    if (this.token) console.log(this.label + ' login berhasil!');
                })
                .catch((error) => {
                    console.warn(this.label + ' login gagal!', error);
                });
        }
    }

    async _login(username, password) {
        // Reset token saat ini
        this.token = undefined;

        // Abaikan jika form kosong (Guest Mode)
        if (
            typeof username !== 'string' ||
            username === '' ||
            typeof password !== 'string' ||
            password === ''
        ) {
            return Promise.resolve();
        }

        const body = JSON.stringify({ email: username, password: password });
        const data = await this._runInPage(
            `return api('auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: ${JSON.stringify(body)},
            });`,
        );

        if (data && data.access_token) {
            this.token = data.access_token;
        } else if (data && data.data && data.data.access_token) {
            this.token = data.data.access_token;
        } else {
            throw new Error('Kredensial tidak valid atau struktur response berubah.');
        }
    }

    async fetchAPI(endpoint) {
        return this._runInPage(`return api(${JSON.stringify(endpoint)});`);
    }

    /**
     * The API and the images of the website answer its own pages only, so `body` runs in a page of the website: a light
     * one (robots.txt) in a hidden window, with the helpers of PAGE_HELPERS. Its result is returned. When the check of the
     * website (Cloudflare) has not been passed yet, it is passed on the home page first, which needs the images for it.
     */
    async _runInPage(body, timeout) {
        const script = `(async () => {
            const authorization = ${JSON.stringify(this.token ? 'Bearer ' + this.token : null)};
            const apiPace = ${Number(this.apiPace) || 0};
            ${PAGE_HELPERS}
            try {
                return { result: await (async () => { ${body} })() };
            } catch (error) {
                return { error: error.message, challenged: error.challenged === true };
            }
        })()`;
        const run = () =>
            Engine.Request.fetchUI(
                new Request(new URL('/robots.txt', this.url), this.requestOptions),
                script,
                timeout,
            );
        let answer = await run();
        if (answer.challenged) {
            await Engine.Request.fetchUI(
                new Request(new URL('/', this.url), this.requestOptions),
                'true',
                Engine.Request.challengeTimeout,
                true,
            );
            answer = await run();
        }
        if (answer.error) {
            throw new Error(answer.error);
        }
        return answer.result;
    }
}
