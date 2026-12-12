import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

export default class ShonenJumpRookie extends Connector {
    constructor() {
        super();
        super.id = 'shonenjumprookie';
        super.label = 'ジャンプルーキー (Jump Rookie)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://rookie.shonenjump.com';
        this.links = {
            login: 'https://rookie.shonenjump.com/account/signin',
        };
    }

    /*
     * The next page of the list is named by the header Tky-Link-Rel-Next, which the Fetch API does not let read here
     * => XMLHttpRequest
     */
    async _fetchWithHeaders(url) {
        return new Promise((resolve, reject) => {
            const xhttp = new XMLHttpRequest();
            xhttp.onreadystatechange = function () {
                if (this.readyState == 4) {
                    if (this.status == 200) {
                        resolve({
                            next: xhttp.getResponseHeader('Tky-Link-Rel-Next'),
                            text: xhttp.responseText,
                        });
                    } else {
                        reject(
                            new Error(
                                `Failed to receive content from "${url}" (status: ${this.status})`,
                            ),
                        );
                    }
                }
            };
            xhttp.open('GET', url, true);
            xhttp.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
            xhttp.send();
        });
    }

    async _getMangaFromURI(uri) {
        const request = new Request(uri, this.requestOptions);
        const [title] = await this.fetchDOM(request, 'h1.series-title, .series-title');
        return new Manga(this, uri.pathname, title.textContent.trim());
    }

    // the series of the API of the website, the next page named by Tky-Link-Rel-Next (Keiyoushi: src/ja/jumprookie)
    async _getMangas() {
        const mangas = [];
        const seen = new Set();
        let url = new URL('/api/media/series_list?type=popular', this.url).href;
        while (url) {
            const { next, text } = await this._fetchWithHeaders(url);
            const fresh = [...this.createDOM(text).querySelectorAll('section.series-contents')]
                .map((element) => {
                    const link = element.querySelector('a');
                    const title = element.querySelector('.series-title');
                    return (
                        link &&
                        title && {
                            id: this.getRootRelativeOrAbsoluteLink(link, this.url),
                            title: title.textContent.trim(),
                        }
                    );
                })
                .filter((manga) => manga && !seen.has(manga.id) && seen.add(manga.id));
            mangas.push(...fresh);
            url = next && fresh.length ? new URL(next, this.url).href : null;
        }
        return mangas;
    }

    async _getChapters(manga) {
        const request = new Request(new URL(manga.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, '#episode-list > li a.episode-content');
        // the oldest comes first
        return data
            .map((element) => ({
                id: this.getRootRelativeOrAbsoluteLink(element, request.url),
                title: element.querySelector('.episode-title').textContent.trim(),
            }))
            .reverse();
    }

    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const data = await this.fetchDOM(request, 'source.js-page-image');
        return data.map((element) => this.getAbsolutePath(element, request.url));
    }
}
