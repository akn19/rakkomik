import GManga from './templates/GManga.mjs';

// read as the Manga Tales extension of Keiyoushi reads it
export default class MangaTales extends GManga {
    constructor() {
        super();
        super.id = 'mangatales';
        super.label = 'MangaTales';
        this.tags = ['manga', 'webtoon', 'arabic'];
        this.url = 'https://www.mangatales.com';
        this.apiurl = this.url;
        this.mediaURL = 'https://media.mangatales.com/uploads/releases/';
    }

    async _getMangaReleases(mangaId) {
        const request = new Request(
            new URL(`/api/mangas/${mangaId}`, this.apiurl),
            this.requestOptions,
        );
        request.headers.set('x-requested-with', 'XMLHttpRequest');
        const data = await this._decrypted(await this.fetchJSON(request));
        return (data.mangaReleases || []).map((release) => {
            // the release names its team (older answers of the API only gave the id of the team)
            const team = (release.teams || []).find((t) => t.id === release.team_id);
            return { ...release, team: release.team_name || (team && team.name) || '' };
        });
    }

    async _getChapters(manga) {
        const releases = await this._getMangaReleases(manga.id);
        return releases.map((release) => {
            let title = 'Vol.' + release.volume + ' Ch.' + release.chapter;
            title += release.title ? ' - ' + release.title : '';
            title += release.team ? ' [' + release.team + ']' : '';
            return {
                // the address of the chapter on the reader of the website (any slug of the manga leads to it)
                id: [manga.id, 'manga-slug', release.chapter, release.team].join('/'),
                title: title,
                language: '',
            };
        });
    }

    async _getPages(chapter) {
        // the API names a chapter by the id of its release: the one of the chapter number and the team of the chapter
        const [mangaId, , number, ...team] = chapter.id.split('/');
        const releases = await this._getMangaReleases(mangaId);
        const release =
            releases.find(
                (entry) => String(entry.chapter) === number && entry.team === team.join('/'),
            ) || releases.find((entry) => String(entry.chapter) === number);
        if (!release) {
            throw new Error(`"${chapter.title}" is no longer listed on ${this.label}.`);
        }
        const request = new Request(
            new URL(`/api/releases/${release.id}`, this.apiurl),
            this.requestOptions,
        );
        request.headers.set('x-requested-with', 'XMLHttpRequest');
        const data = await this._decrypted(await this.fetchJSON(request));
        return (data.hq_pages || data.mq_pages || data.lq_pages || '')
            .split('\r\n')
            .filter((image) => image.trim())
            .map((image) => this.createConnectorURI(new URL(image, this.mediaURL).href));
    }
}
