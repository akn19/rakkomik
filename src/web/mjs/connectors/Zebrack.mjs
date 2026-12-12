import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Zebrack (zebrack-comic.shueisha.co.jp), as HaruNeko reads it (Zebrack.ts; Keiyoushi has no Zebrack extension, its
 * Manga Million is another service of Shueisha): protobuf answers of api2.zebrack-comic.com, except the back numbers
 * and the viewer of magazines and the search of gravures, which stay on api.zebrack-comic.com. The list is the search
 * for every letter and digit. A title holds its chapters and volumes, a magazine its issues, a gravure itself. The
 * viewers need the device secret that the website keeps in its local storage; a viewer that answers nothing is asked
 * again for the trial. Images are XOR-ed with their hex `encryptionKey`.
 */
export default class Zebrack extends Connector {
    constructor() {
        super();
        super.id = 'zebrack';
        super.label = 'Zebrack (ゼブラック)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://zebrack-comic.shueisha.co.jp';
        this.apiURL = 'https://api2.zebrack-comic.com/api/';
        this.oldApiURL = 'https://api.zebrack-comic.com/api/';
        this.protoTypes = '/mjs/connectors/Zebrack.proto';
        this.responseRootType = 'Zebrack.Response';
    }

    _fetchProto(path, base, rootType, params = {}) {
        const uri = new URL(path, base);
        uri.searchParams.set('os', 'browser');
        Object.entries(params).forEach(([name, value]) => uri.searchParams.set(name, value));
        return this.fetchPROTO(new Request(uri, this.requestOptions), this.protoTypes, rootType);
    }

    async _getMangaFromURI(uri) {
        const [, type, id] = uri.pathname.split('/');
        if (type === 'magazine') {
            const { magazine } = await this._fetchProto(
                'v3/magazine_detail',
                this.apiURL,
                'Zebrack.MagazineDetailViewV3',
                { magazine_id: id },
            );
            return new Manga(this, '/magazine/' + id, magazine.name.trim());
        }
        if (type === 'gravure') {
            const { gravure } = await this._fetchProto(
                'v3/gravure_detail',
                this.apiURL,
                'Zebrack.GravureDetailViewV3',
                { gravure_id: id },
            );
            return new Manga(this, '/gravure/' + id, gravure.name.trim());
        }
        const { titleDetailView } = await this._fetchProto(
            'browser/title_detail',
            this.apiURL,
            this.responseRootType,
            { title_id: id },
        );
        return new Manga(this, '/title/' + id, titleDetailView.titleName.trim());
    }

    async _getMangas() {
        const mangas = new Map();
        const add = (id, title) => mangas.has(id) || mangas.set(id, { id, title: title.trim() });
        for (const character of '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
            // titles and magazines, linked with the scheme of the app (garaku://magazine_detail?magazineId=1)
            const { mangas: found } = await this._fetchProto(
                'v3/title_search',
                this.apiURL,
                'Zebrack.SearchResultViewV3',
                { search_order: 'related', keyword: character },
            );
            for (const { transitionUrl, mainText } of found || []) {
                const link = new URL(transitionUrl);
                const magazine = link.searchParams.get('magazineId');
                const title = link.searchParams.get('titleId');
                if (magazine || title) {
                    add(magazine ? '/magazine/' + magazine : '/title/' + title, mainText);
                }
            }
            const { gravures } = await this._fetchProto(
                'v3/gravure_search',
                this.oldApiURL,
                'Zebrack.GravureListViewV3',
                { keyword: character, search_order: 'related' },
            );
            (gravures || []).forEach(({ id, name }) => add('/gravure/' + id, name));
        }
        return [...mangas.values()];
    }

    _shortTitle(name, manga) {
        return name.replace(manga.title, '').trim() || name.trim();
    }

    async _getChapters(manga) {
        const [, type, id, , issueId] = manga.id.split('/');
        if (type === 'magazine') {
            // a magazine issue that was added as a manga of its own
            if (issueId) {
                return [{ id: `magazine/${id}/${issueId}`, title: manga.title }];
            }
            const backnumbers = (year) =>
                this._fetchProto(
                    'browser/magazine_backnumbers',
                    this.oldApiURL,
                    this.responseRootType,
                    {
                        magazine_id: id,
                        year,
                    },
                );
            const { magazineBacknumberView: years } = await backnumbers('');
            const chapters = [];
            for (const year of (years && years.tabs) || []) {
                const { magazineBacknumberView: view } = await backnumbers(year);
                chapters.push(
                    ...((view && view.issues) || []).map((issue) => ({
                        id: `magazine/${id}/${issue.issueId}`,
                        title: this._shortTitle(issue.issueName, manga),
                    })),
                );
            }
            return chapters;
        }
        if (type === 'gravure') {
            return [{ id: `gravure/${id}`, title: manga.title }];
        }
        const { groups } = await this._fetchProto(
            'v3/title_chapter_list',
            this.apiURL,
            'Zebrack.TitleChapterListViewV3',
            { title_id: id },
        );
        const chapters = (groups || [])
            .flatMap((group) => group.chapters || [])
            .map((chapter) => ({
                id: `chapter/${id}/${chapter.id}`,
                title: this._shortTitle(chapter.mainName, manga),
            }));
        const { volumeListView } = await this._fetchProto(
            'browser/title_volume_list',
            this.apiURL,
            this.responseRootType,
            { title_id: id },
        );
        const volumes = ((volumeListView && volumeListView.volumes) || []).map((volume) => ({
            id: `volume/${id}/${volume.volumeId}`,
            title: this._shortTitle(volume.volumeName, manga),
        }));
        return [...chapters.reverse(), ...volumes.reverse()];
    }

    async _getPages(chapter) {
        const [type, mangaId, chapterId] = chapter.id.split('/');
        const secret = await Engine.Request.fetchUI(
            new Request(new URL(this.url), this.requestOptions),
            'localStorage.getItem("device_secret_key") || ""',
        );
        let images = [];
        if (type === 'chapter') {
            const uri = new URL('v3/chapter_viewer', this.apiURL);
            const request = new Request(uri, {
                ...this.requestOptions,
                method: 'POST',
                body: new URLSearchParams({
                    secret,
                    os: 'browser',
                    title_id: mangaId,
                    chapter_id: chapterId,
                    type: 'normal',
                }).toString(),
            });
            request.headers.set('content-type', 'application/x-www-form-urlencoded');
            const { pages } = await this.fetchPROTO(
                request,
                this.protoTypes,
                'Zebrack.ChapterViewerViewV3',
            );
            images = (pages || []).map((page) => page.image);
        }
        if (type === 'volume') {
            const { pages } = await this._fetchViewer(
                'v3/manga_volume_viewer',
                this.apiURL,
                'Zebrack.VolumeViewerViewV3',
                { title_id: mangaId, volume_id: chapterId, secret },
                (data) => data.pages && data.pages.length,
            );
            images = (pages || []).map((page) => page.image);
        }
        if (type === 'magazine') {
            const { magazineViewerView } = await this._fetchViewer(
                'browser/magazine_viewer',
                this.oldApiURL,
                this.responseRootType,
                { magazine_id: mangaId, magazine_issue_id: chapterId, secret },
                (data) => data.magazineViewerView && data.magazineViewerView.images,
            );
            images = (magazineViewerView && magazineViewerView.images) || [];
        }
        if (type === 'gravure') {
            const { images: found } = await this._fetchViewer(
                'v3/gravure_viewer',
                this.apiURL,
                'Zebrack.GravureViewerViewV3',
                { gravure_id: mangaId, secret },
                (data) => data.images && data.images.length,
            );
            images = found || [];
        }
        images = images.filter((image) => image && image.imageUrl);
        if (!images.length) {
            throw new Error(
                'No image data available, make sure your account is logged in and the chapter is purchased!',
            );
        }
        return images.map((image) => this.createConnectorURI(image));
    }

    // the viewer, asked again for the trial when it answers nothing (HaruNeko: FetchViewer)
    async _fetchViewer(path, base, rootType, params, answered) {
        const data = await this._fetchProto(path, base, rootType, { ...params, is_trial: '0' });
        return answered(data)
            ? data
            : this._fetchProto(path, base, rootType, { ...params, is_trial: '1' });
    }

    async _handleConnectorURI(payload) {
        const uri = new URL(payload.imageUrl);
        const request = new Request(uri, this.requestOptions);
        const response = await fetch(request);
        const buffer = await response.arrayBuffer();
        const data = {
            mimeType: response.headers.get('content-type'),
            data: await this._decryptXOR(buffer, payload.encryptionKey),
        };
        this._applyRealMime(data);
        return data;
    }

    _decryptXOR(encrypted, key) {
        if (key) {
            let t = new Uint8Array(key.match(/.{1,2}/g).map((e) => parseInt(e, 16)));
            let s = new Uint8Array(encrypted);
            for (let n = 0; n < s.length; n++) {
                s[n] ^= t[n % t.length];
            }
            return s;
        } else {
            return new Uint8Array(encrypted);
        }
    }
}
