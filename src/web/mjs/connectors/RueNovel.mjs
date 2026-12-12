import LuiNovelTheme from './templates/LuiNovelTheme.mjs';

// Rue Novel runs on the theme of Lui Novel
export default class RueNovel extends LuiNovelTheme {
    constructor() {
        super();
        super.id = 'ruenovel';
        super.label = 'Rue Novel';
        this.url = 'https://ruenovel.site';
    }
}
