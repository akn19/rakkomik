import React from 'react';

const SelectionContext = React.createContext(null);

/**
 * Shared manga/chapter/connector selection (classic selectedConnector,
 * selectedManga, selectedChapter binding). Panels and content read and
 * write the same selection; routes only carry deep-linkable reader targets.
 */
export function SelectionProvider({ children }) {
    const [connectorId, setConnectorId] = React.useState('');
    const [manga, setManga] = React.useState(null);
    // counts every pick of a manga, also of the one that is selected already: the chapter list asks its website again
    const [mangaPick, setMangaPick] = React.useState(0);
    const [chapter, setChapter] = React.useState(null);
    // Filtered + sorted chapter list as shown in the panel (classic
    // getFilteredAndSortedList): the reader steps through this order.
    const [chapterOrder, setChapterOrder] = React.useState([]);

    const selectConnector = React.useCallback((id) => {
        setConnectorId(id);
        setManga(null);
        setChapter(null);
    }, []);

    const selectManga = React.useCallback((entry) => {
        setManga(entry);
        setMangaPick((count) => count + 1);
        setChapter(null);
    }, []);

    const value = React.useMemo(
        () => ({
            connectorId,
            selectConnector,
            manga,
            mangaPick,
            selectManga,
            chapter,
            setChapter,
            chapterOrder,
            setChapterOrder,
        }),
        [connectorId, selectConnector, manga, mangaPick, selectManga, chapter, chapterOrder],
    );

    return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

export function useSelection() {
    const selection = React.useContext(SelectionContext);
    if (!selection) {
        throw new Error('useSelection() must be used inside <SelectionProvider>!');
    }
    return selection;
}
