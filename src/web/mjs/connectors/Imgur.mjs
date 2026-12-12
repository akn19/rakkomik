import Connector from '../engine/Connector.mjs';
import Manga from '../engine/Manga.mjs';

/*
 * Imgur, as HaruNeko reads it (Keiyoushi has no extension for it): the page of a post /gallery/<slug>-<id> carries the
 * post in window.postDataJSON, its title and its images (media[].url); a single image is no album of the API.
 */
export default class Imgur extends Connector {
    constructor() {
        super();
        super.id = 'imgur';
        super.label = 'Imgur';
        this.tags = ['hosting'];
        this.url = 'https://imgur.com';
    }

    // `/gallery/<id>` or `/gallery/<words of the title>-<id>`: the id
    _idOf(path) {
        const match = path.match(/\/gallery\/(?:[^/]*-)?(\w+)\/?$/);
        if (!match) {
            throw new Error('The link is no post of the gallery of Imgur (/gallery/...)!');
        }
        return match[1];
    }

    async _fetchPost(id, script) {
        const request = new Request(new URL('/gallery/' + id, this.url), this.requestOptions);
        return Engine.Request.fetchUI(
            request,
            `new Promise((resolve, reject) => {
                setTimeout(() => {
                    try {
                        const post = JSON.parse(window.postDataJSON);
                        resolve(${script});
                    } catch (error) {
                        reject(error);
                    }
                }, 1500);
            })`,
        );
    }

    async _getMangaFromURI(uri) {
        const id = this._idOf(uri.pathname);
        const title = await this._fetchPost(id, 'post.title');
        return new Manga(this, id, (title || id).trim());
    }

    async _getMangas() {
        let msg =
            'This website does not provide a manga list, please copy and paste the URL containing the images directly from your browser into HakuNeko.';
        throw new Error(msg);
    }

    async _getChapters(manga) {
        return [
            {
                id: manga.id,
                title: manga.title,
                language: '',
            },
        ];
    }

    async _getPages(chapter) {
        return this._fetchPost(chapter.id, 'post.media.map(image => image.url)');
    }
}
