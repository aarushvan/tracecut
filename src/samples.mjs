/**
 * Built-in realistic systems profiling pairs for browser & CLI demonstrations.
 */

export const SAMPLES = {
  'ast-merge': {
    id: 'ast-merge',
    label: 'AST merge regression (Go indexer)',
    summary: 'Sorting and regex compilation introduced in mergeChunks() during index compaction.',
    before: [
      'main;indexWorker;readBatch;decodeProto 180',
      'main;indexWorker;readBatch;crc32c_arm64 65',
      'main;indexWorker;mergeChunks;appendPosting 210',
      'main;indexWorker;mergeChunks;radixSortIds 95',
      'main;indexWorker;writeSegment;zstdCompress 160',
      'main;indexWorker;writeSegment;fsyncFd 40',
      'main;httpServe;routeQuery;searchBtree 150'
    ].join('\n'),
    after: [
      'main;indexWorker;readBatch;decodeProto 175',
      'main;indexWorker;readBatch;crc32c_arm64 62',
      'main;indexWorker;mergeChunks;appendPosting 110',
      'main;indexWorker;mergeChunks;regexCompileFilter 320',
      'main;indexWorker;mergeChunks;sort.pdqsort 190',
      'main;indexWorker;writeSegment;zstdCompress 155',
      'main;indexWorker;writeSegment;fsyncFd 38',
      'main;httpServe;routeQuery;searchBtree 90'
    ].join('\n')
  },
  'http-parser': {
    id: 'http-parser',
    label: 'Zero-copy header parser (C++ edge proxy)',
    summary: 'Replacing per-header std::string copies with arena slices eliminates allocator contention.',
    before: [
      'eventLoop;epollWait;handleConn;readSocket 140',
      'eventLoop;epollWait;handleConn;parseHeaders;malloc_chunk 310',
      'eventLoop;epollWait;handleConn;parseHeaders;trimWhitespace 115',
      'eventLoop;epollWait;handleConn;routeMatch;radixLookup 90',
      'eventLoop;epollWait;handleConn;upstreamFlush;tlsWrite 220'
    ].join('\n'),
    after: [
      'eventLoop;epollWait;handleConn;readSocket 135',
      'eventLoop;epollWait;handleConn;parseHeaders;arenaSlice 45',
      'eventLoop;epollWait;handleConn;parseHeaders;simdScanColon 68',
      'eventLoop;epollWait;handleConn;routeMatch;radixLookup 88',
      'eventLoop;epollWait;handleConn;upstreamFlush;tlsWrite 210'
    ].join('\n')
  }
};
