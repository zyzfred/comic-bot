import { useCallback, useEffect, useRef, useState } from "react";

import type { CharacterLibrarySnapshot } from "../shared/character-library-contract";
import type { StaticComicDesktopApi } from "../shared/desktop-api";

type CharacterLibraryBoundary = Pick<
  StaticComicDesktopApi,
  | "getCharacterLibrary"
  | "chooseCharacterLibraryDirectory"
  | "openCharacterLibrary"
  | "publishCharacterLibraryEntry"
  | "renameCharacterLibraryEntry"
  | "importCharacterLibraryEntry"
>;

export type CharacterLibraryOperation =
  | "choose"
  | "open"
  | "publish"
  | "rename"
  | "import"
  | null;

export interface CharacterLibraryWorkspaceController {
  snapshot: CharacterLibrarySnapshot | null;
  loading: boolean;
  operation: CharacterLibraryOperation;
  problemCode: string | null;
  reload(): Promise<void>;
  chooseDirectory(): Promise<void>;
  openDirectory(): Promise<void>;
  publish(characterDesignId: string, name: string | undefined): Promise<void>;
  rename(entryId: string, name: string): Promise<void>;
  importEntry(entryId: string): Promise<void>;
}

export function useCharacterLibraryWorkspace(input: {
  selectedSourceId: string | null;
  onCharacterDesignsChanged(): Promise<void>;
}): CharacterLibraryWorkspaceController {
  const [snapshot, setSnapshot] = useState<CharacterLibrarySnapshot | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [operation, setOperation] = useState<CharacterLibraryOperation>(null);
  const [problemCode, setProblemCode] = useState<string | null>(null);
  const requestId = useRef(0);
  const mounted = useRef(true);
  const selectedSourceIdRef = useRef(input.selectedSourceId);
  selectedSourceIdRef.current = input.selectedSourceId;

  useEffect(
    () => {
      mounted.current = true;
      return () => {
        mounted.current = false;
      };
    },
    [],
  );

  const reload = useCallback(async () => {
    const currentRequest = ++requestId.current;
    setLoading(true);
    try {
      const result = await characterLibraryBoundary().getCharacterLibrary();
      if (!mounted.current || currentRequest !== requestId.current) {
        return;
      }
      if (result.ok) {
        setSnapshot(result.value);
        setProblemCode(null);
      } else {
        setProblemCode(result.problem.code);
      }
    } catch {
      if (mounted.current && currentRequest === requestId.current) {
        setProblemCode("character_library.load_failed");
      }
    } finally {
      if (mounted.current && currentRequest === requestId.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const chooseDirectory = useCallback(async () => {
    setOperation("choose");
    setProblemCode(null);
    try {
      const result = await characterLibraryBoundary().chooseCharacterLibraryDirectory();
      if (!mounted.current) {
        return;
      }
      if (result.ok) {
        if (result.value !== null) {
          setSnapshot(result.value);
        }
      } else {
        setProblemCode(result.problem.code);
      }
    } catch {
      if (mounted.current) {
        setProblemCode("character_library.choose_failed");
      }
    } finally {
      if (mounted.current) {
        setOperation(null);
      }
    }
  }, []);

  const openDirectory = useCallback(async () => {
    setOperation("open");
    setProblemCode(null);
    try {
      const result = await characterLibraryBoundary().openCharacterLibrary();
      if (mounted.current && !result.ok) {
        setProblemCode(result.problem.code);
      }
    } catch {
      if (mounted.current) {
        setProblemCode("character_library.open_failed");
      }
    } finally {
      if (mounted.current) {
        setOperation(null);
      }
    }
  }, []);

  const publish = useCallback(
    async (characterDesignId: string, name: string | undefined) => {
      const sourceId = selectedSourceIdRef.current;
      if (sourceId === null) {
        setProblemCode("character_library.source_required");
        return;
      }
      setOperation("publish");
      setProblemCode(null);
      try {
        const result = await characterLibraryBoundary().publishCharacterLibraryEntry({
          sourceId,
          characterDesignId,
          ...(name === undefined ? {} : { name }),
        });
        if (!mounted.current) {
          return;
        }
        if (result.ok) {
          setSnapshot(result.value);
        } else {
          setProblemCode(result.problem.code);
        }
      } catch {
        if (mounted.current) {
          setProblemCode("character_library.publish_failed");
        }
      } finally {
        if (mounted.current) {
          setOperation(null);
        }
      }
    },
    [],
  );

  const rename = useCallback(async (entryId: string, name: string) => {
    setOperation("rename");
    setProblemCode(null);
    try {
      const result = await characterLibraryBoundary().renameCharacterLibraryEntry({
        entryId,
        name,
      });
      if (!mounted.current) {
        return;
      }
      if (result.ok) {
        setSnapshot(result.value);
      } else {
        setProblemCode(result.problem.code);
      }
    } catch {
      if (mounted.current) {
        setProblemCode("character_library.rename_failed");
      }
    } finally {
      if (mounted.current) {
        setOperation(null);
      }
    }
  }, []);

  const importEntry = useCallback(
    async (entryId: string) => {
      const sourceId = selectedSourceIdRef.current;
      if (sourceId === null) {
        setProblemCode("character_library.source_required");
        return;
      }
      setOperation("import");
      setProblemCode(null);
      try {
        const result = await characterLibraryBoundary().importCharacterLibraryEntry({
          sourceId,
          entryId,
        });
        if (!mounted.current) {
          return;
        }
        if (!result.ok) {
          setProblemCode(result.problem.code);
          return;
        }
        await input.onCharacterDesignsChanged();
        if (mounted.current) {
          await reload();
        }
      } catch {
        if (mounted.current) {
          setProblemCode("character_library.import_failed");
        }
      } finally {
        if (mounted.current) {
          setOperation(null);
        }
      }
    },
    [input.onCharacterDesignsChanged, reload],
  );

  return {
    snapshot,
    loading,
    operation,
    problemCode,
    reload,
    chooseDirectory,
    openDirectory,
    publish,
    rename,
    importEntry,
  };
}

function characterLibraryBoundary(): CharacterLibraryBoundary {
  return window.staticComic;
}
