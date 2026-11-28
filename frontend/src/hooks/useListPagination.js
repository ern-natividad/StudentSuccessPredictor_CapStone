import { useCallback, useMemo, useState } from "react";

/**
 * Client-side list pagination helper.
 * @param {unknown[]} items
 * @param {{ pageSize?: number, resetKey?: string | number }} [options]
 */
export const useListPagination = (
  items,
  { pageSize = 10, resetKey } = {},
) => {
  const [pageState, setPageState] = useState({
    page: 1,
    pageSize,
    resetKey,
  });
  const list = useMemo(
    () => (Array.isArray(items) ? items : []),
    [items],
  );
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize) || 1);
  const samePageScope =
    pageState.pageSize === pageSize && Object.is(pageState.resetKey, resetKey);
  const currentPage = Math.min(
    samePageScope ? pageState.page : 1,
    totalPages,
  );

  const setCurrentPage = useCallback(
    (nextPageOrUpdater) => {
      setPageState((previous) => {
        const previousPage =
          previous.pageSize === pageSize &&
          Object.is(previous.resetKey, resetKey)
            ? previous.page
            : 1;
        const requestedPage =
          typeof nextPageOrUpdater === "function"
            ? nextPageOrUpdater(previousPage)
            : nextPageOrUpdater;

        return {
          page: Math.min(Math.max(1, requestedPage), totalPages),
          pageSize,
          resetKey,
        };
      });
    },
    [pageSize, resetKey, totalPages],
  );

  const pageItems = useMemo(() => {
    const startIndex = (currentPage - 1) * pageSize;
    return list.slice(startIndex, startIndex + pageSize);
  }, [list, currentPage, pageSize]);

  return {
    currentPage,
    setCurrentPage,
    pageItems,
    totalItems,
    totalPages,
    pageSize,
  };
};

export default useListPagination;
