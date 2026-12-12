import LuiNovelTheme from './templates/LuiNovelTheme.mjs';

export default class LuiNovel extends LuiNovelTheme {
    constructor() {
        super();
        super.id = 'luinovel';
        super.label = 'Lui Novel';
        this.url = 'https://luinovel.site';
    }
}
