// Each group is one displayed cell, in chronological order. Empty buckets
// don't reset the previous version; a transition can also be inside a bucket.
export function versionMarkers(groups: number[][]) {
  let previous: number | undefined;
  return groups.map((versions) => {
    const changes: number[] = [];
    for (const version of versions) {
      if (version > 0 && version !== previous) {
        if (previous !== undefined && !changes.length) changes.push(previous);
        changes.push(version);
        previous = version;
      }
    }
    const boundary = changes.length > 1;
    return { boundary, label: boundary ? `V${changes.join("→")}` : "" };
  });
}
