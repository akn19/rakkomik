import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class VizShonenJump extends Connector {
    constructor() {
        super();
        super.id = 'vizshonenjump';
        super.label = 'Viz - Shonen Jump';
        this.tags = ['manga', 'english'];
        this.url = 'https://www.viz.com';
        this.requestOptions.headers.set('x-referer', this.url);
        this.config = {
            throttle: {
                label: 'Throttle Requests [ms]',
                description:
                    'Enter the timespan in [ms] to delay consecuitive HTTP requests.\nImage links may expire too fast and therefore downloads may fail.',
                input: 'numeric',
                min: 500,
                max: 30000,
                value: 500,
            },
        };
    }

    async _getUserInfo() {
        let uri = new URL('/account/refresh_login_links', this.url);
        let request = new Request(uri, this.requestOptions);
        let dom = await this.fetchDOM(request);
        let data = [...dom.querySelectorAll('script')]
            .map((script) => script.textContent)
            .join('\n');
        let links = dom.querySelector('div#o_account-links-content');
        return {
            isLoggedIn: links
                ? links.getAttribute('logged_in') === 'true'
                : /user_id\s*=\s*[1-9]\d*/.test(data),
            isAdult: /adult\s*=\s*true/.test(data),
            isMember: /is_sj_subscriber\s*=\s*true/.test(data),
            isVizManga: /is_vm_subscriber\s*=\s*true/.test(data),
        };
    }

    async _getMangasAvailibleByVolumes() {
        const request = new Request(new URL('/account/library', this.url), this.requestOptions);
        let data = await this.fetchDOM(request);

        if (data.innerText.includes('Log in to view your library')) {
            // User isn't logged in, so there's no availible volumes
            return [];
        }

        data = [...data.querySelectorAll('table.purchase-table a')];

        return data.map((manga) => {
            return {
                id: manga.pathname,
                title: manga.innerText.trim(),
            };
        });
    }

    /**
     * The series of a service (shonenjump or vizmanga) that have free chapters.
     * The website sends the visitors of other countries to the start page of the service instead.
     */
    async _getMangasAvailibleByService(service) {
        const request = new Request(
            new URL(`/manga-books/${service}/section/free-chapters`, this.url),
            this.requestOptions,
        );
        const dom = await this.fetchDOM(request);
        return [...dom.querySelectorAll('div.o_sortable > a.o_chapters-link')].map((element) => {
            const slug = new URL(element.href).pathname.split('/').filter(Boolean)[2];
            const title = element.querySelector('div.pad-x-rg') || element;
            return {
                id: `/${service}/chapters/${slug}`,
                title: title.textContent.trim(),
            };
        });
    }

    async _getMangas() {
        const chapters = [
            ...(await this._getMangasAvailibleByService('shonenjump')),
            ...(await this._getMangasAvailibleByService('vizmanga')),
        ];
        if (chapters.length === 0) {
            throw new Error(
                'This website is geolocked. It can only be accessed from the USA.\nYou may use MANGA Plus instead.',
            );
        }
        const mangas = [...(await this._getMangasAvailibleByVolumes()), ...chapters];
        return mangas.filter(
            (manga, index) => mangas.findIndex((other) => other.id === manga.id) === index,
        );
    }

    /**
     * The chapters of a series of a service (shonenjump or vizmanga), the ones that need a subscription only for its
     * subscribers (their link is a script that asks to join).
     */
    async _getServiceChapters(manga, service) {
        const auth = await this._getUserInfo();
        const isSubscriber = service === 'vizmanga' ? auth.isVizManga : auth.isMember;
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const dom = await this.fetchDOM(request);
        const elements = [
            ...dom.querySelectorAll('section.section_chapters a.o_chapter-container[id^="ch-"]'),
        ];
        if (elements.length === 0 && dom.querySelector('section.section_static')) {
            throw new Error(
                'This website is geolocked. It can only be accessed from the USA.\nYou may use MANGA Plus instead.',
            );
        }

        return elements
            .map((element) => {
                const target = (element.dataset.targetUrl || '').trim();
                const locked = target.startsWith('javascript');
                if (!target || (locked && !isSubscriber)) {
                    return undefined;
                }
                // a locked chapter: javascript:...('join to read','/<service>/<slug>/chapter/<id>?action=read')
                const link = locked
                    ? target.slice(target.indexOf(",'") + 2, target.lastIndexOf("'"))
                    : target;
                const id = this.getRootRelativeOrAbsoluteLink(link, this.url);
                return { id, title: this._chapterTitle(element, id) };
            })
            .filter(Boolean);
    }

    _chapterTitle(element, id) {
        // chapters with a date have their title in a second table, the others are a line of text
        if (element.querySelector(':scope div:nth-child(1) table')) {
            const cell = element.querySelector(':scope div:nth-child(2) table td');
            return cell ? cell.textContent.trim() : 'Oneshot';
        }
        const display = element.querySelector('.disp-id');
        const text = (display || element).textContent.trim();
        if (text) {
            return text;
        }
        const number = id.match(/chapter-([-_0-9]+)\//);
        return number ? 'Ch. ' + number[1].replace(/[-_]/g, '.') : id;
    }

    async _getMangaVolumes(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        let data = await this.fetchDOM(request);

        if (data.innerText.includes('Log in to view your library')) {
            throw new Error(
                'Lost your login cookie between fetching the manga list and now (fetching the volume list), please log back in.',
                this.label,
                'info',
            );
        }

        let volumeNames = [...data.querySelectorAll('#o_products tr td:nth-child(3)')].map(
            (volume) => {
                return volume.innerText;
            },
        );

        let firstVolumeName = volumeNames[0].substring(0, volumeNames[0].indexOf('Vol.'));
        let allNamesMatch = volumeNames.every((volume) => {
            return volume.startsWith(firstVolumeName);
        });

        let volumes = [...data.querySelectorAll('#o_products tr td:last-of-type a')].map(
            (volume) => {
                return {
                    id: this.getRootRelativeOrAbsoluteLink(volume, this.url).substring(1),
                    title: 'Vol. ' + volume.href.match(/-volume-([-_0-9]+)/i)[1],
                };
            },
        );

        // We're dealing with a manga that contains multiple subseries, so we must give each volume the full name provided or else
        // the user won't be able to differentiate between series, and would have conflicting volume numbers.
        if (!allNamesMatch) {
            for (let i = 0; i < volumes.length; i++) {
                volumes[i].title = volumeNames[i];
            }
        }

        return volumes;
    }

    async _getChapters(manga) {
        if (manga.id.startsWith('/shonenjump/chapters')) {
            return await this._getServiceChapters(manga, 'shonenjump');
        }
        if (manga.id.startsWith('/vizmanga/chapters')) {
            return await this._getServiceChapters(manga, 'vizmanga');
        }
        if (manga.id.startsWith('/account/library')) {
            return await this._getMangaVolumes(manga);
        }

        throw new Error(
            `Failed to get chapters/volumes for manga ${manga.id}, because the manga type is not supported!`,
        );
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        let response = await fetch(request);
        let responseData = await response.text();

        let pageCount = 0;
        let mangaID = 0;

        if (chapter.id.startsWith('read/manga')) {
            // a volume of the library (bought with an account)
            pageCount = parseInt(
                [
                    ...responseData.matchAll(
                        /<div\s+class="mar-b-md">\s*<strong>\s*Length\s*<\/strong>\s+(\d+)\s+pages\s*<\/div>/g,
                    ),
                ][0][1],
            );
            mangaID = parseInt(
                [...responseData.matchAll(/var\s+mangaCommonId\s*=\s*(\d+)/g)][0][1],
            );
        } else {
            pageCount = parseInt(responseData.match(/var\s+pages\s*=\s*(\d+)/)[1]);
            mangaID = chapter.id.match(/chapter\/(\d+)/)[1];
        }

        const auth = await this._getUserInfo();
        const login = auth.isLoggedIn ? 'active' : 'false';
        // the link of the first page tells whether the account may read the chapter
        const access = await this._fetchPageLink(mangaID, 0, chapter.id, login);
        if (access.ok === 0) {
            throw new Error(
                'Log in on the website and subscribe to its service to read this chapter.',
            );
        }

        return Array.from({ length: pageCount + 1 }, (_, index) =>
            this.createConnectorURI({ id: mangaID, page: index, referer: chapter.id, login }),
        );
    }

    /**
     * Ask the website for the (short-lived) link of the image of a page.
     */
    async _fetchPageLink(mangaID, page, referer, login) {
        const uri = new URL('/manga/get_manga_url', this.url);
        uri.searchParams.set('device_id', 3);
        uri.searchParams.set('manga_id', mangaID);
        uri.searchParams.set('pages', page);
        const request = new Request(uri, this.requestOptions);
        request.headers.set('x-referer', new URL(referer, this.url).href);
        request.headers.set('accept', 'application/json, text/javascript, */*; q=0.01');
        request.headers.set('x-requested-with', 'XMLHttpRequest');
        request.headers.set('x-client-login', login);
        const response = await fetch(request);
        const text = (await response.text()).trim();
        try {
            const { ok, data } = JSON.parse(text);
            const link = data && typeof data === 'object' ? Object.values(data)[0] : data;
            return { ok, link };
        } catch {
            // an older answer: only the link
            return { ok: undefined, link: text };
        }
    }

    async _handleConnectorURI(payload) {
        try {
            const { link } = await this._fetchPageLink(
                payload.id,
                payload.page,
                payload.referer,
                payload.login || 'false',
            );

            // Image request
            const request = new Request(new URL(link), this.requestOptions);
            request.headers.set('x-referer', new URL(payload.referer, this.url).href);
            request.headers.set('x-origin', new URL(this.url).origin);
            const response = await fetch(request);
            const blob = await response.blob();
            // the order of the tiles is the image unique id of the EXIF data, an image without it is not scrambled
            const key = this._getImageUniqueID(await blob.arrayBuffer());
            if (!key) {
                const data = await this._blobToBuffer(blob);
                this._applyRealMime(data);
                return data;
            }
            const bitmap = await createImageBitmap(blob);
            const canvas = this._unscramble(
                bitmap,
                key.split(':').map((value) => parseInt(value, 16)),
            );
            const data = await this._canvasToBlob(canvas);
            return this._blobToBuffer(data);
        } catch {
            throw new Error(
                'Failed to retrieve image data. Please report at https://github.com/manga-download/hakuneko/issues',
            );
        }
    }

    /**
     * The image is a grid of 10 x 15 tiles with gaps of 10 pixels between them: the tiles of the border stay where they
     * are, the 8 x 13 tiles inside are moved to the places the key names.
     */
    _unscramble(bitmap, key) {
        const columns = 10;
        const rows = 15;
        const inner = columns - 2;
        const gap = 10;
        const width = bitmap.width - (columns - 1) * gap;
        const height = bitmap.height - (rows - 1) * gap;
        const tileWidth = Math.floor(width / columns);
        const tileHeight = Math.floor(height / rows);
        const strideWidth = tileWidth + gap;
        const strideHeight = tileHeight + gap;

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        const draw = (sx, sy, w, h, dx, dy) => ctx.drawImage(bitmap, sx, sy, w, h, dx, dy, w, h);

        // the border: the first row, the first column, the last row and the last column
        draw(0, 0, width, tileHeight, 0, 0);
        draw(0, strideHeight, tileWidth, height - 2 * tileHeight, 0, tileHeight);
        const lastRow = (rows - 1) * strideHeight;
        draw(0, lastRow, width, bitmap.height - lastRow, 0, (rows - 1) * tileHeight);
        const lastColumn = (columns - 1) * strideWidth;
        draw(
            lastColumn,
            strideHeight,
            tileWidth + (width - columns * tileWidth),
            height - 2 * tileHeight,
            (columns - 1) * tileWidth,
            tileHeight,
        );

        // the tiles inside
        key.forEach((target, source) => {
            draw(
                ((source % inner) + 1) * strideWidth,
                (Math.floor(source / inner) + 1) * strideHeight,
                tileWidth,
                tileHeight,
                ((target % inner) + 1) * tileWidth,
                (Math.floor(target / inner) + 1) * tileHeight,
            );
        });
        return canvas;
    }

    /**
     * Minimal EXIF reader for the ImageUniqueID tag (0xA420, ASCII) inside the
     * EXIF sub-IFD (0x8769). Replaces exif-js for this connector; returns the
     * tag value or null when absent/unparseable.
     */
    _getImageUniqueID(buffer) {
        try {
            let view = new DataView(buffer);
            // JPEG SOI + segment scan for APP1 (Exif)
            if (view.getUint16(0) !== 0xffd8) {
                return null;
            }
            let offset = 2;
            let tiff = null;
            while (offset + 4 < view.byteLength) {
                if (view.getUint8(offset) !== 0xff) {
                    break;
                }
                let marker = view.getUint8(offset + 1);
                let length = view.getUint16(offset + 2);
                if (
                    marker === 0xe1 &&
                    length > 8 &&
                    view.getUint32(offset + 4) === 0x45786966 && // 'Exif'
                    view.getUint16(offset + 8) === 0x0000
                ) {
                    tiff = offset + 10;
                    break;
                }
                if (marker === 0xda) {
                    // start of scan: no metadata beyond
                    break;
                }
                offset += 2 + length;
            }
            if (tiff === null) {
                return null;
            }
            // NOTE: helpers take absolute file offsets; stored numbers that
            // are TIFF-relative offsets get tiff added at use (ifd0, sub-IFD,
            // string value). Short ASCII values live inline at the entry.
            let little = view.getUint16(tiff) === 0x4949; // 'II' vs 'MM'
            let get16 = (at) => (little ? view.getUint16(at, true) : view.getUint16(at));
            let get32 = (at) => (little ? view.getUint32(at, true) : view.getUint32(at));
            let readASCII = (at, count) => {
                let chars = [];
                for (let i = 0; i < count; i++) {
                    chars.push(String.fromCharCode(view.getUint8(at + i)));
                }
                return chars.join('').replace(/\0.*$/, '');
            };
            let findTag = (ifd) => {
                let count = get16(ifd);
                for (let i = 0; i < count; i++) {
                    let entry = ifd + 2 + i * 12;
                    if (get16(entry) === 0xa420 && get16(entry + 2) === 2) {
                        // ASCII
                        let count = get32(entry + 4);
                        let value = get32(entry + 8);
                        return readASCII(count <= 4 ? entry + 8 : tiff + value, count);
                    }
                }
                return null;
            };
            let ifd0 = tiff + get32(tiff + 4);
            // EXIF sub-IFD first, plain IFD0 as fallback
            let count = get16(ifd0);
            for (let i = 0; i < count; i++) {
                if (get16(ifd0 + 2 + i * 12) === 0x8769) {
                    let sub = findTag(tiff + get32(ifd0 + 2 + i * 12 + 8));
                    if (sub) {
                        return sub;
                    }
                }
            }
            return findTag(ifd0);
        } catch {
            return null;
        }
    }

    async _canvasToBlob(canvas) {
        return new Promise((resolve) => {
            canvas.toBlob(
                (data) => {
                    resolve(data);
                },
                Engine.Settings.recompressionFormat.value,
                parseFloat(Engine.Settings.recompressionQuality.value) / 100,
            );
        });
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        // a series: /<service>/chapters/<slug>
        const [service, directory, slug] = uri.pathname.split('/').filter(Boolean);
        if (directory === 'chapters' && slug) {
            const [title] = await this.fetchDOM(request, 'section#series-intro h2');
            return new Manga(this, `/${service}/chapters/${slug}`, title.textContent.trim());
        }
        // a volume of the library
        const [link] = await this.fetchDOM(request, 'div#product_row h3.section_title a');
        return new Manga(this, new URL(link.href).pathname, link.textContent.trim());
    }
}
