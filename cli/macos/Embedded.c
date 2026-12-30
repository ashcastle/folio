#include <mach-o/getsect.h>
#include <mach-o/ldsyms.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <limits.h>
#include <zlib.h>

const uint8_t *officer_section(const char *name, unsigned long *size) {
    const char *segment = strncmp(name, "__ofw", 5) == 0 ? "__FOLIO" : "__TEXT";
    return getsectiondata(&_mh_execute_header, segment, name, size);
}

// Compressed data reaches here only from the executable or a matching,
// digest-checked Folio engine. Reject truncation and ignored trailing bytes.
int officer_inflate(const uint8_t *input, size_t n, uint8_t *output, size_t expected) {
    if (n > UINT_MAX || expected > UINT_MAX) return 0;
    z_stream s = {0};
    s.next_in = (Bytef *)input; s.avail_in = (uInt)n;
    s.next_out = output; s.avail_out = (uInt)expected;
    if (inflateInit2(&s, 16 + MAX_WBITS) != Z_OK) return 0;
    int ok = inflate(&s, Z_FINISH) == Z_STREAM_END && s.total_out == expected && !s.avail_in;
    inflateEnd(&s);
    return ok;
}
