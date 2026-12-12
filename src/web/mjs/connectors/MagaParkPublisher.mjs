import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * マンガPark (manga-park.com), as the MangaParkPublisher extension of Keiyoushi (src/ja/mangaparkpublisher of
 * keiyoushi/extensions-source, 2026-12) and HaruNeko read it: the mangas are the series of the weekdays, every chapter
 * of a title page is listed (free or not), the pages come from /api/chapter/<id> and every image is XOR-ed with its key.
 */
export default class MagaParkPublisher extends Connector {
    constructor() {
        super();
        super.id = 'manga-park';
        super.label = 'マンガPark (Manga-Park)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://manga-park.com';
    }

    async _getMangaFromURI(uri) {
        const [element] = await this.fetchDOM(
            new Request(uri, this.requestOptions),
            'div.titleMain div.titleInfo h1',
        );
        return new Manga(this, uri.pathname + uri.search, element.textContent.trim());
    }

    async _getMangas() {
        const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun', 'end'];
        const mangas = new Map();
        for (const day of days) {
            const request = new Request(`${this.url}/series/${day}`, this.requestOptions);
            const anchors = await this.fetchDOM(
                request,
                'div.list div.series ul.common-list li a, div.list div.series div.titles li a',
                5,
            );
            for (const anchor of anchors) {
                const title = anchor.querySelector('div.info h3');
                const id = this.getRootRelativeOrAbsoluteLink(anchor, request.url);
                if (title && !mangas.has(id)) {
                    mangas.set(id, { id, title: title.textContent.trim() });
                }
            }
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const items = await this.fetchDOM(request, 'div.chapter ul li[data-chapter-id]');
        // the page lists the oldest chapter first
        return items.reverse().map((item) => ({
            id: item.dataset.chapterId,
            title: item.querySelector('p.chapterTitle').textContent.trim(),
        }));
    }

    async _getPages(chapter) {
        const uri = new URL('/api/chapter/' + chapter.id, this.url);
        const response = await fetch(new Request(uri, this.requestOptions));
        // a chapter that is not bought answers 401 (Keiyoushi: "Log in via WebView and purchase this chapter")
        if (response.status === 401) {
            throw new Error(
                `The chapter '${chapter.title}' must be bought: log in on the website and purchase it to read it!`,
            );
        }
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const { data } = await response.json();
        return data.chapter
            .flatMap((part) => part.images)
            .map((image) =>
                this.createConnectorURI({
                    url: this.getAbsolutePath(image.path, uri.href),
                    key: image.key,
                }),
            );
    }

    async _handleConnectorURI(payload) {
        const response = await fetch(new Request(payload.url, this.requestOptions));
        const data = {
            mimeType: response.headers.get('content-type'),
            data: this._decryptImage(await response.arrayBuffer(), this._decodeKey(payload.key)),
        };
        this._applyRealMime(data);
        return data;
    }

    _decryptImage(encrypted, key) {
        const decrypted = new Uint8Array(encrypted);
        for (let index = 0; index < decrypted.length; index++) {
            decrypted[index] ^= key[index % key.length];
        }
        return decrypted;
    }

    _decodeKey(key) {
        return atob(key)
            .split('')
            .map((character) => character.charCodeAt(0));
    }
}
