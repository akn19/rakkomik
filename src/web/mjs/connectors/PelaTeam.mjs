import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class PelaTeam extends Connector {
    constructor() {
        super();
        super.id = 'pelateam';
        super.label = 'Pela Team';
        this.tags = ['manga', 'italian'];
        this.url = 'https://pelateam.org';
    }

    canHandleURI(uri) {
        return uri.hostname.replace(/^www\./, '') === new URL(this.url).hostname;
    }

    /**
     * A series is only known by its name, in the "manga" parameter of the reader's address: the id is the address of
     * the series with that parameter as the link writes it (the ids stored so far were made the same way).
     */
    _mangaId(uri) {
        const match = uri.search.match(/[?&]manga=([^&#]*)/);
        return match && match[1] ? '/Computer/?manga=' + match[1] : null;
    }

    async _getMangaFromURI(uri) {
        // a link to a chapter leads to its series as well
        const id = this._mangaId(uri);
        if (!id) {
            throw new Error(`The link "${uri.href}" does not name a series!`);
        }
        const request = new Request(new URL(id, this.url), this.requestOptions);
        const [data] = await this.fetchDOM(request, 'div.listed2 .nomeserie a');
        return new Manga(this, id, data.textContent.trim());
    }

    async _getMangas() {
        const request = new Request(new URL('/Computer/', this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'div.listed .nomeserie a');
        return data
            .map((element) => {
                const id = this._mangaId(new URL(element.getAttribute('href'), request.url));
                return id ? { id, title: element.textContent.trim() } : null;
            })
            .filter(Boolean);
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        // the English and Japanese links lead to other websites
        const data = await this.fetchDOM(request, 'a[title="Capitolo Italiano"]');
        return data.map((element) => {
            const uri = new URL(element.getAttribute('href'), request.url);
            const name = element.querySelector('b');
            return {
                id: this.getRootRelativeOrAbsoluteLink(uri, this.url),
                title: (name || element).textContent.trim(),
            };
        });
    }

    async _getPages(chapter) {
        // the reader lists every page in imageArray, relative to its own address
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const response = await fetch(request);
        if (!response.ok) {
            throw new Error(
                `Failed to receive content from "${request.url}" (status: ${response.status}) - ${response.statusText}`,
            );
        }
        const content = await response.text();
        return [...content.matchAll(/imageArray\[\d+\]\s*=\s*'([^']+)'/g)].map(
            (match) => new URL(match[1], request.url).href,
        );
    }
}
