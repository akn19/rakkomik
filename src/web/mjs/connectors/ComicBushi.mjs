import YoungChampion from './YoungChampion.mjs';

/*
 * Comic Growl (formerly Comic Bushiroad WEB): a website of the ComiciViewer now (the extension of Keiyoushi, all/comicgrowl,
 * reads it with the theme comiciviewer), see YoungChampion.mjs.
 */
export default class ComicBushi extends YoungChampion {
    constructor() {
        super();
        super.id = 'comicbushi';
        super.label = 'コミックブシロードWEB (Comic Bushiroad WEB / Growl)';
        this.tags = ['manga', 'japanese'];
        this.url = 'https://comic-growl.com';
        this.links = {
            login: 'https://comic-growl.com/signin',
        };
    }
}
