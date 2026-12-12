import Publus from './templates/Publus.mjs';
import Manga from '../engine/Manga.mjs';

/**
 * The API as the MangaPlus extension of Keiyoushi asks it: the titles of `title_list/allV2` (in groups, a title in each of
 * its languages), the chapters of `title_detailV3` and the pages of `manga_viewer_v3`, whose images are only sent for the
 * token of the viewer. Every request carries a session token of its own.
 */
export default class ShueishaMangaPlus extends Publus {
    constructor() {
        super();
        super.id = 'shueishamangaplus';
        super.label = 'MANGA Plus by Shueisha';
        this.tags = ['manga', 'high-quality', 'english', 'spanish'];
        this.url = 'https://mangaplus.shueisha.co.jp';
        this.apiURL = 'https://jumpg-webapi.tokyo-cdn.com';
        this.protoTypes = '/mjs/connectors/ShueishaMangaPlus.proto';
        this.rootType = 'MangaPlus.Response';
        this.requestOptions.headers.set('SESSION-TOKEN', crypto.randomUUID());
    }

    _getLanguage(language) {
        const languages = {
            1: '[es]',
            2: '[fr]',
            3: '[id]',
            4: '[pt-br]',
            5: '[ru]',
            6: '[th]',
            7: '[de]',
            9: '[vi]',
        };
        return languages[language] || '[en]';
    }

    async _fetchAPI(path) {
        const request = new Request(new URL(path, this.apiURL), this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        request.headers.set('x-origin', this.url);
        const data = await this.fetchPROTO(request, this.protoTypes, this.rootType);
        if (!data.success) {
            const popup = data.error && (data.error.englishPopup || data.error.spanishPopup);
            throw new Error(
                popup && (popup.body || popup.subject)
                    ? `${popup.subject || ''} ${popup.body || ''}`.trim()
                    : `The website did not answer "${path}"!`,
            );
        }
        return data.success;
    }

    async _getMangaFromURI(uri) {
        const id = uri.pathname.match(/\/(\d+)$/)[1];
        const { titleDetailView } = await this._fetchAPI(
            `/api/title_detailV3?title_id=${id}&clang=eng`,
        );
        const title = titleDetailView.title;
        return new Manga(this, id, `${title.name} ${this._getLanguage(title.language)}`);
    }

    async _getMangas() {
        const { allTitlesViewV2 } = await this._fetchAPI('/api/title_list/allV2');
        const mangas = new Map();
        for (const group of allTitlesViewV2.allTitlesGroup || []) {
            for (const title of group.titles || []) {
                if (title.titleId && !mangas.has(title.titleId)) {
                    mangas.set(title.titleId, {
                        id: title.titleId,
                        title: `${title.name} ${this._getLanguage(title.language)}`,
                    });
                }
            }
        }
        return [...mangas.values()];
    }

    async _getChapters(manga) {
        const { titleDetailView } = await this._fetchAPI(
            `/api/title_detailV3?title_id=${manga.id}&clang=eng`,
        );
        // the chapters in the middle of a long list are not readable, and an expired chapter has no subtitle
        return (titleDetailView.chapterListGroup || [])
            .flatMap((group) => [
                ...(group.firstChapterList || []),
                ...(group.lastChapterList || []),
            ])
            .filter((chapter) => chapter.subTitle !== undefined)
            .map((chapter) => {
                return {
                    id: chapter.chapterId,
                    title: chapter.subTitle || chapter.name,
                    language: '',
                };
            })
            .reverse();
    }

    async _getPages(chapter) {
        const uri = new URL('/api/manga_viewer_v3', this.apiURL);
        uri.searchParams.set('chapter_id', chapter.id);
        uri.searchParams.set('split', 'yes');
        uri.searchParams.set('img_quality', 'super_high');
        uri.searchParams.set('clang', 'eng');
        const { mangaViewer } = await this._fetchAPI(uri.pathname + uri.search);
        return (mangaViewer.pages || [])
            .filter((page) => page.mangaPage)
            .map((page) =>
                this.createConnectorURI({
                    imageUrl: page.mangaPage.imageUrl,
                    mode: page.mangaPage.encryptionKey ? 'xor' : 'raw',
                    encryption: {
                        pattern: null,
                        key: page.mangaPage.encryptionKey,
                    },
                    viewToken: mangaViewer.viewToken || '',
                }),
            );
    }

    async _handleConnectorURI(payload) {
        const request = new Request(new URL(payload.imageUrl, this.url), this.requestOptions);
        request.headers.set('x-referer', this.url + '/');
        if (payload.viewToken) {
            request.headers.set('Plus-Vw-Token', payload.viewToken);
        }
        const response = await fetch(request);
        if (payload.mode === 'xor') {
            const data = {
                mimeType: response.headers.get('content-type'),
                data: this._decryptXOR(await response.arrayBuffer(), payload.encryption.key),
            };
            this._applyRealMime(data);
            return data;
        }
        const data = await this._blobToBuffer(await response.blob());
        this._applyRealMime(data);
        return data;
    }
}
