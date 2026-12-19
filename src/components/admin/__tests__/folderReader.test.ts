import { describe, expect, it } from 'vitest';
import {
  collectImagesFromEntries,
  collectMediaFromEntries,
  groupByLeafFolder,
  isImageFileName,
  isSupportedMediaFileName,
  isSupportedVideoFileName,
  isVideoFileName,
  readAllDirectoryEntries,
  readDroppedFolders,
  readEntryTree,
  splitAlbumCap,
  type DataTransferItemLike,
  type DirectoryReaderLike,
  type DroppedFile,
  type FileSystemEntryLike,
} from '../folderReader';

function fakeFile(name: string): File {
  return { name } as unknown as File;
}

function fileEntry(name: string): FileSystemEntryLike {
  return {
    isFile: true,
    isDirectory: false,
    name,
    file(onSuccess) {
      onSuccess(fakeFile(name));
    },
  };
}

function directoryEntry(name: string, children: FileSystemEntryLike[]): FileSystemEntryLike {
  let served = false;
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader(): DirectoryReaderLike {
      return {
        readEntries(onSuccess) {
          if (served) {
            onSuccess([]);
            return;
          }
          served = true;
          onSuccess(children);
        },
      };
    },
  };
}

/** Mimics Chrome: readEntries() returns at most 100 entries per call. */
function pagedReader(entries: FileSystemEntryLike[], pageSize = 100): DirectoryReaderLike {
  let offset = 0;
  return {
    readEntries(onSuccess) {
      const page = entries.slice(offset, offset + pageSize);
      offset += page.length;
      onSuccess(page);
    },
  };
}

function droppedFile(name: string, relativePath: string): DroppedFile {
  return { relativePath, file: fakeFile(name) };
}

describe('readAllDirectoryEntries', () => {
  it('loops readEntries() past the 100-entry page limit', async () => {
    const entries = Array.from({ length: 120 }, (_, index) => fileEntry(`photo-${index}.jpg`));
    const reader = pagedReader(entries);
    const read = await readAllDirectoryEntries(reader);
    expect(read).toHaveLength(120);
    expect(read[0].name).toBe('photo-0.jpg');
    expect(read[119].name).toBe('photo-119.jpg');
  });

  it('returns an empty array for an empty directory', async () => {
    await expect(readAllDirectoryEntries(pagedReader([]))).resolves.toEqual([]);
  });

  it('rejects when readEntries reports an error', async () => {
    const reader: DirectoryReaderLike = {
      readEntries(_onSuccess, onError) {
        onError?.(new Error('permission denied'));
      },
    };
    await expect(readAllDirectoryEntries(reader)).rejects.toThrow('permission denied');
  });
});

describe('image/video classification', () => {  it('classifies extensions case-insensitively', () => {
    expect(isImageFileName('IMG_0001.JPG')).toBe(true);
    expect(isImageFileName('print.webp')).toBe(true);
    expect(isImageFileName('clip.mp4')).toBe(false);
    expect(isImageFileName('notes.txt')).toBe(false);
    expect(isVideoFileName('clip.MP4')).toBe(true);
    expect(isVideoFileName('IMG_0001.JPG')).toBe(false);
  });

  it('accepts only jpg, jpeg, png and webp images the server can sanitize', () => {
    for (const name of ['a.jpg', 'b.jpeg', 'c.png', 'd.webp', 'E.JPEG']) {
      expect(isImageFileName(name)).toBe(true);
    }
    for (const name of ['a.heic', 'b.avif', 'c.gif', 'd.bmp', 'e.tiff', 'f.tif', 'g.heif']) {
      expect(isImageFileName(name)).toBe(false);
    }
  });
});

describe('collectImagesFromEntries', () => {
  it('keeps images and reports skipped videos', () => {
    const entries = [
      droppedFile('a.jpg', 'Trip/a.jpg'),
      droppedFile('c.mp4', 'Trip/c.mp4'),
      droppedFile('b.png', 'Trip/b.png'),
    ];
    const { images, skipped } = collectImagesFromEntries(entries);
    expect(images.map((entry) => entry.relativePath)).toEqual(['Trip/a.jpg', 'Trip/b.png']);
    expect(skipped).toEqual(['Trip/c.mp4']);
  });

  it('skips unsupported image formats instead of attempting a 415 upload', () => {
    const entries = [
      droppedFile('a.jpg', 'Trip/a.jpg'),
      droppedFile('b.png', 'Trip/b.png'),
      droppedFile('c.webp', 'Trip/c.webp'),
      droppedFile('d.heic', 'Trip/d.heic'),
      droppedFile('e.avif', 'Trip/e.avif'),
      droppedFile('f.gif', 'Trip/f.gif'),
      droppedFile('g.bmp', 'Trip/g.bmp'),
      droppedFile('h.tiff', 'Trip/h.tiff'),
    ];
    const { images, skipped } = collectImagesFromEntries(entries);
    expect(images.map((entry) => entry.relativePath)).toEqual([
      'Trip/a.jpg',
      'Trip/b.png',
      'Trip/c.webp',
    ]);
    expect(skipped).toEqual([
      'Trip/d.heic',
      'Trip/e.avif',
      'Trip/f.gif',
      'Trip/g.bmp',
      'Trip/h.tiff',
    ]);
  });
});

describe('groupByLeafFolder', () => {
  it('groups files by the leaf folder that contains them', () => {
    const groups = groupByLeafFolder([
      droppedFile('a.jpg', 'Trip/Day 1/a.jpg'),
      droppedFile('b.jpg', 'Trip/Day 1/b.jpg'),
      droppedFile('c.jpg', 'Trip/Day 2/c.jpg'),
      droppedFile('d.jpg', 'Trip/d.jpg'),
    ]);
    expect(groups.map((group) => group.folder)).toEqual(['Day 1', 'Day 2', 'Trip']);
    expect(groups[0].files).toHaveLength(2);
    expect(groups[1].files).toHaveLength(1);
    expect(groups[2].files).toHaveLength(1);
  });
});

describe('readEntryTree', () => {
  it('walks nested directories and records relative paths', async () => {
    const root = directoryEntry('Trip', [
      fileEntry('a.jpg'),
      directoryEntry('Day 2', [fileEntry('b.jpg'), fileEntry('clip.mp4')]),
    ]);
    const entries = await readEntryTree(root);
    expect(entries.map((entry) => entry.relativePath)).toEqual([
      'Trip/a.jpg',
      'Trip/Day 2/b.jpg',
      'Trip/Day 2/clip.mp4',
    ]);
  });
});

describe('readDroppedFolders', () => {
  it('reads a dropped folder with 120 photos and 3 mp4 videos past the page limit', async () => {
    const photos = Array.from({ length: 120 }, (_, index) => fileEntry(`photo-${index}.jpg`));
    const videos = Array.from({ length: 3 }, (_, index) => fileEntry(`clip-${index}.mp4`));
    const unsupported = [fileEntry('legacy.mkv')];
    const root = directoryEntry('Trip', [...photos, ...videos, ...unsupported]);

    const items: DataTransferItemLike[] = [
      { kind: 'file', webkitGetAsEntry: () => root },
    ];
    const groups = await readDroppedFolders(items);

    expect(groups).toHaveLength(1);
    expect(groups[0].folder).toBe('Trip');
    expect(groups[0].files).toHaveLength(123);
    expect(groups[0].skipped).toEqual(['Trip/legacy.mkv']);
  });

  it('splits nested leaf folders into separate albums', async () => {
    const root = directoryEntry('Trip', [
      fileEntry('cover.jpg'),
      directoryEntry('Day 2', [fileEntry('b.jpg')]),
    ]);
    const groups = await readDroppedFolders([{ kind: 'file', webkitGetAsEntry: () => root }]);
    const folders = groups.map((group) => group.folder).sort();
    expect(folders).toEqual(['Day 2', 'Trip']);
  });

  it('accepts flat image and supported video files dropped without a directory entry', async () => {
    const items: DataTransferItemLike[] = [
      { kind: 'file', getAsFile: () => fakeFile('a.jpg') },
      { kind: 'file', getAsFile: () => fakeFile('clip.mp4') },
      { kind: 'file', getAsFile: () => fakeFile('raw.avi') },
    ];
    const groups = await readDroppedFolders(items);
    expect(groups).toHaveLength(1);
    expect(groups[0].folder).toBe('');
    expect(groups[0].files).toHaveLength(2);
    expect(groups[0].skipped).toEqual(['raw.avi']);
  });
});

describe('splitAlbumCap', () => {
  it('caps a >20-file folder and reports the overflow instead of getting stuck', () => {
    const files = Array.from({ length: 25 }, (_, index) => fakeFile(`photo-${index}.jpg`));
    const { accepted, overflow } = splitAlbumCap(files, 20);
    expect(accepted).toHaveLength(20);
    expect(overflow).toBe(5);
    expect(accepted[0].name).toBe('photo-0.jpg');
    expect(accepted[19].name).toBe('photo-19.jpg');
  });

  it('leaves folders within the cap untouched', () => {
    const files = Array.from({ length: 20 }, (_, index) => fakeFile(`photo-${index}.jpg`));
    expect(splitAlbumCap(files, 20)).toEqual({ accepted: files, overflow: 0 });
  });
});

describe('supported video classification & mixed media drops', () => {
  it('accepts mp4, mov, webm, m4v and rejects avi, mkv, ogv', () => {
    for (const name of ['a.mp4', 'b.MOV', 'c.webm', 'd.m4v']) {
      expect(isSupportedVideoFileName(name)).toBe(true);
      expect(isSupportedMediaFileName(name)).toBe(true);
    }
    for (const name of ['a.avi', 'b.mkv', 'c.ogv', 'd.txt']) {
      expect(isSupportedVideoFileName(name)).toBe(false);
    }
  });

  it('keeps supported images and videos together in collectMediaFromEntries and skips unsupported', () => {
    const entries = [
      droppedFile('a.jpg', 'Trip/a.jpg'),
      droppedFile('b.mp4', 'Trip/b.mp4'),
      droppedFile('c.mov', 'Trip/c.mov'),
      droppedFile('d.mkv', 'Trip/d.mkv'),
    ];
    const { media, skipped } = collectMediaFromEntries(entries);
    expect(media.map((entry) => entry.relativePath)).toEqual([
      'Trip/a.jpg',
      'Trip/b.mp4',
      'Trip/c.mov',
    ]);
    expect(skipped).toEqual(['Trip/d.mkv']);
  });
});
