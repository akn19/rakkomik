import Iken from './templates/Iken.mjs';

export default class VortexScans extends Iken {
    constructor() {
        super();
        super.id = 'vortexscans';
        super.label = 'VortexScans';
        this.tags = ['manga', 'english', 'scanlation'];
        this.url = 'https://vortexscans.org';
        // the API is on its own subdomain, and its list names the novels of the website as comics
        this.apiURL = 'https://api.vortexscans.org/api/';
        this.hideNovelsListedAsComics = true;
        this.links = {
            login: 'https://vortexscans.org/auth/signin',
        };
    }
}
