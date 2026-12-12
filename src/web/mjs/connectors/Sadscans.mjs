import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class Sadscans extends Connector {
    constructor() {
        super();
        super.id = 'sadscans';
        super.label = 'Sadscans';
        this.tags = ['manga', 'turkish', 'scanlation'];
        this.url = 'https://sadscans.net';
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [data] = await this.fetchDOM(request, 'div.container h1');
        return new Manga(this, uri.pathname, data.textContent.trim());
    }

    async _getMangas() {
        const request = new Request(new URL('/seriler', this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'a.block.group');
        return data.map((element) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: element.querySelector('h3').textContent.trim(),
            };
        });
    }

    async _getChapters(manga) {
        // the chapters come from the tRPC API of the website, for the slug of the series
        const uri = new URL('/api/trpc/seriesSingle.getSeriesData', this.url);
        uri.searchParams.set('batch', '1');
        uri.searchParams.set(
            'input',
            JSON.stringify({ 0: { json: { sef: manga.id.split('/').filter(Boolean).pop() } } }),
        );
        const [data] = await this.fetchJSON(new Request(uri, this.requestOptions));
        return data.result.data.json.chapters.map((chapter) => {
            return {
                id: this.getRootRelativeOrAbsoluteLink(chapter.href, this.url),
                title: `${chapter.no}. Bölüm - ${chapter.name}`,
            };
        });
    }

    async _getPages(chapter) {
        // the reader puts its images into the page with a script
        const script = `
            new Promise((resolve, reject) => {
                const started = Date.now();
                const poll = () => {
                    const images = [...document.querySelectorAll('.reader-img')].map((image) => image.src).filter(Boolean);
                    if (images.length > 0) {
                        resolve(images);
                    } else if (Date.now() - started > 20000) {
                        reject(new Error('No images were found in the reader of the chapter!'));
                    } else {
                        setTimeout(poll, 500);
                    }
                };
                setTimeout(poll, 2000);
            });
        `;
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        return Engine.Request.fetchUI(request, script);
    }
}
