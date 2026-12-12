import WordPressMadara from './templates/WordPressMadara.mjs';

// the images of a chapter, in the window
const CHAPTER_IMAGES = '.reading-content img.wp-manga-chapter-img';

export default class ManhwaRaw extends WordPressMadara {
    constructor() {
        super();
        super.id = 'manhwaraw';
        super.label = 'Manhwa Raw';
        this.tags = ['hentai', 'english'];
        this.url = 'https://manhwa-raw.com';
        this.listMode = 'archive';
    }

    async _getMangasFromPage(page) {
        const mangas = await super._getMangasFromPage(page);
        // titles end with the type of the series: "Title >> MANHWA"
        return mangas.map((manga) => ({
            ...manga,
            title: manga.title.replace(/\s*>>\s*\S+$/, ''),
        }));
    }

    // the scripts of the chapter put the images into the page: they run in a window, which loads no images
    async _getPages(chapter) {
        const request = new Request(new URL(chapter.id, this.url), this.requestOptions);
        const script = `
            new Promise((resolve, reject) => {
                let count = 0;
                const interval = setInterval(() => {
                    const images = [...document.querySelectorAll('${CHAPTER_IMAGES}')];
                    if (images.length > 0 && images.length === count) {
                        clearInterval(interval);
                        resolve(images.map(image => (image.dataset.src || image.dataset.lazySrc || image.getAttribute('src') || '').trim()));
                    }
                    count = images.length;
                }, 500);
                setTimeout(() => {
                    clearInterval(interval);
                    reject(new Error('The images of the chapter did not show up!'));
                }, 20000);
            });
        `;
        const images = await Engine.Request.fetchUI(request, script);
        return images.filter(Boolean).map((image) =>
            this.createConnectorURI({
                url: new URL(image, request.url).href,
                referer: request.url,
            }),
        );
    }
}
