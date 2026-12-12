import CoreView from './templates/CoreView.mjs';

export default class ShonenJumpPlus extends CoreView {
    constructor() {
        super();
        super.id = 'shonenjumpplus';
        super.label = '少年ジャンプ＋ (Shonen Jump +)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://shonenjumpplus.com';
        // the lists of the website: the series, the one-shots and the finished series (as Keiyoushi reads them)
        this.path = ['/series', '/series/oneshot', '/series/finished'];
        this.queryManga = 'ul.series-list li a';
        this.queryMangaTitle = 'h2.series-list-title';
    }

    async _getMangas() {
        // a series can be in more than one list
        const mangas = await super._getMangas();
        return mangas.filter(
            (manga, index) => index === mangas.findIndex((other) => other.id === manga.id),
        );
    }

    async _getChapters(manga) {
        if (/^\/(magazine|volume)\/\d+$/.test(manga.id)) {
            let request = new Request(new URL(this.url + manga.id), this.requestOptions);
            let data = await this.fetchDOM(request, '.episode-header-title');
            return [
                {
                    id: manga.id,
                    title: data[0].textContent.replace(manga.title, '').trim(),
                },
            ];
        } else {
            return super._getChapters(manga);
        }
    }
}
