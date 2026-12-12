import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Mangabox (www.mangabox.me), as the MangaBoxMe extension of Keiyoushi reads it (src/ja/mangaboxme of
 * keiyoushi/extensions-source, 2026-12): the website is a reader on the "honshi" API. The GraphQL query that the
 * search of the website runs on lists every manga, the episodes come from a JSON-RPC call, and the images of an episode
 * are fetched through /api/honshi/image and XOR-ed with the one byte `mask`. The ids stay those of the old website: the
 * manga is its number, the chapter the path /reader/<manga>/episodes/<episode>/.
 */

const API = 'https://www.mangabox.me/api/honshi';

const MANGAS_QUERY = `query Search {
  honshiMangas {
    mangaID
    title
  }
}`;

export default class Mangabox extends Connector {
    constructor() {
        super();
        super.id = 'mangabox';
        super.label = 'Mangabox';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://www.mangabox.me';
        this.requestOptions.headers.set('X-Requested-With', 'XMLHttpRequest');
        this.requestOptions.headers.set('x-referer', this.url + '/reader/');
    }

    // `/reader/<manga>/...`: the number of the manga
    _mangaIdOf(path) {
        const match = String(path).match(/\/reader\/(\d+)/);
        return match ? match[1] : String(path).replace(/\D/g, '');
    }

    async _getEpisodes(mangaId) {
        const request = new Request(API + '/jsonrpc', {
            ...this.requestOptions,
            method: 'POST',
            body: JSON.stringify({
                jsonrpc: '2.0',
                method: 'get_all_episodes_by_manga_id',
                params: { mangaId: String(mangaId), withTags: 1 },
            }),
        });
        request.headers.set('content-type', 'application/json');
        const { result } = await this.fetchJSON(request);
        return result;
    }

    async _getMangaFromURI(uri) {
        const id = this._mangaIdOf(uri.pathname);
        const { title } = await this._getEpisodes(id);
        return new Manga(this, id, title.trim());
    }

    async _getMangas() {
        const { honshiMangas } = await this.fetchGraphQL(API + '/graphql', 'Search', MANGAS_QUERY);
        return honshiMangas.map((manga) => ({
            id: String(manga.mangaID),
            title: manga.title.trim(),
        }));
    }

    async _getChapters(manga) {
        const mangaId = this._mangaIdOf(manga.id);
        const { episodes } = await this._getEpisodes(mangaId);
        const now = Date.now() / 1000;
        return (
            episodes
                // episodes that are announced but not out yet
                .filter((episode) => !episode.downloadableDate || episode.downloadableDate <= now)
                .map((episode) => ({
                    id: `/reader/${mangaId}/episodes/${episode.id || episode.episodeId}/`,
                    title:
                        episode.displayVolume ||
                        `第${String(episode.volume).replace(/\.0$/, '')}話`,
                }))
                .reverse()
        );
    }

    async _getPages(chapter) {
        const episodeId = chapter.id.match(/\/episodes\/(\d+)/)[1];
        const uri = new URL(`${API}/episode/${episodeId}/images`);
        const response = await fetch(new Request(uri, this.requestOptions));
        // an episode that is neither free nor rented answers 404
        if (response.status === 404) {
            throw new Error(
                `The chapter '${chapter.title}' must be rented or bought: log in on the website to read it!`,
            );
        }
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${uri.href}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const { imageUrls, mask } = await response.json();
        return (imageUrls || []).map((url) => {
            const image = new URL(API + '/image');
            image.searchParams.set('d', url);
            return this.createConnectorURI({ url: image.href, mask });
        });
    }

    async _handleConnectorURI(payload) {
        const response = await fetch(new Request(payload.url, this.requestOptions));
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (payload.mask) {
            for (let index = 0; index < bytes.length; index++) {
                bytes[index] ^= payload.mask;
            }
        }
        const data = { mimeType: response.headers.get('content-type'), data: bytes };
        this._applyRealMime(data);
        return data;
    }
}
