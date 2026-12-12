import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * ニコニコ漫画 (formerly seiga.nicovideo.jp, now manga.nicovideo.jp and sp.manga.nicovideo.jp), as the NicovideoSeiga
 * extension of Keiyoushi (src/ja/nicovideoseiga of keiyoushi/extensions-source, 2026-12) and HaruNeko read it: titles,
 * episodes and frames (pages) come from the API of the apps (api.nicomanga.jp); the pages of a paid episode come from
 * drm.cdn.nicomanga.jp, XOR-ed with the first 8 bytes of the hash in their address. The list is read from the pages of
 * /manga/list of the desktop website (HaruNeko), Keiyoushi has no list. The ids stay those of the old website:
 * /comic/<id> for a manga, /watch/mg<id> for an episode.
 */

const API = 'https://api.nicomanga.jp/api/v1/app/manga';

export default class NicoNicoSeiga extends Connector {
    constructor() {
        super();
        super.id = 'niconicoseiga';
        super.label = 'ニコニコ静画 (niconico seiga)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://sp.manga.nicovideo.jp';
        this.desktopURL = 'https://manga.nicovideo.jp';
        this.links = {
            login: 'https://account.nicovideo.jp/login',
        };
    }

    canHandleURI(uri) {
        return /^https?:\/\/(?:(?:sp\.)?manga|seiga)\.nicovideo\.jp$/.test(uri.origin);
    }

    // the API answers a single result as an object and several as a list
    async _fetchAPI(path) {
        const { data } = await this.fetchJSON(new Request(API + path, this.requestOptions));
        return [].concat(data.result);
    }

    async _getMangaFromURI(uri) {
        const id = uri.pathname.match(/\/comic\/(\d+)/)[1];
        const [manga] = await this._fetchAPI('/contents/' + id);
        return new Manga(this, '/comic/' + id, manga.meta.title.trim());
    }

    async _getMangas() {
        const mangas = new Map();
        for (let page = 1, run = true; run; page++) {
            const uri = new URL('/manga/list', this.desktopURL);
            uri.searchParams.set('page', page);
            const anchors = await this.fetchDOM(
                new Request(uri, this.requestOptions),
                'div.mg_title div.title a',
            );
            const before = mangas.size;
            for (const anchor of anchors) {
                const id = '/comic/' + anchor.pathname.split('/').pop();
                if (!mangas.has(id)) {
                    mangas.set(id, { id, title: anchor.textContent.trim() });
                }
            }
            // a page past the end answers nothing (or the last page again)
            run = mangas.size > before;
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        const id = manga.id.split('/').pop();
        const episodes = await this._fetchAPI(`/contents/${id}/episodes`);
        return (
            episodes
                // episodes withdrawn by the publisher
                .filter((episode) => episode.own_status.sell_status !== 'publication_finished')
                .sort((self, other) => other.meta.number - self.meta.number)
                .map((episode) => ({
                    id: '/watch/mg' + episode.id,
                    title: episode.meta.title.trim(),
                }))
        );
    }

    async _getPages(chapter) {
        const id = chapter.id.match(/(\d+)\/?$/)[1];
        const uri = new URL(`${API}/episodes/${id}/frames`);
        uri.searchParams.set('enable_webp', 'true');
        const response = await fetch(new Request(uri, this.requestOptions));
        // Keiyoushi: a paid episode is bought in the apps, a free one may need a login
        if (response.status === 403) {
            throw new Error(
                `The chapter '${chapter.title}' is not available: log in on the website, or buy it in the official app!`,
            );
        }
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const { data } = await response.json();
        return [].concat(data.result).map((frame) =>
            this.createConnectorURI({
                url: frame.meta.source_url,
                key: this._keyOf(frame.meta),
            }),
        );
    }

    // the key of a paid image: its hash (HaruNeko), or the hash in its address (Keiyoushi)
    _keyOf(meta) {
        if (meta.drm_hash) {
            return meta.drm_hash.slice(0, 16);
        }
        const match = meta.source_url.match(/drm\.cdn\.nicomanga\.jp\/image\/([a-f0-9]+)_\d+\//);
        return match ? match[1].slice(0, 16) : '';
    }

    async _handleConnectorURI(payload) {
        const request = new Request(payload.url, this.requestOptions);
        request.headers.set(
            'accept',
            'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
        );
        const response = await fetch(request);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const data = {
            mimeType: response.headers.get('content-type') || 'image/webp',
            data: payload.key ? this._decrypt(bytes, payload.key) : bytes,
        };
        this._applyRealMime(data);
        return data;
    }

    _decrypt(bytes, key) {
        const keys = [];
        for (let index = 0; index < 8; index++) {
            keys.push(parseInt(key.slice(2 * index, 2 * index + 2), 16));
        }
        for (let index = 0; index < bytes.length; index++) {
            bytes[index] ^= keys[index % 8];
        }
        return bytes;
    }
}
