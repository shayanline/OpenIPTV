# Language Registry Data

OpenIPTV uses English reference names from the [IANA Language Subtag Registry](https://www.iana.org/assignments/language-subtag-registry/language-subtag-registry), with [ISO 639-2 bibliographic and terminology aliases](https://www.loc.gov/standards/iso639-2/ISO-639-2_utf-8.txt) from the Library of Congress.

The IANA protocol registry data is made available under the Creative Commons CC0 1.0 dedication. The [IANA licensing statement](https://www.iana.org/help/licensing-terms) explains its public domain dedication, which is included in [CC0-1.0.txt](CC0-1.0.txt).

The generated project lookup is not an authoritative registry distribution. Its IANA revision date is recorded in src/services/languageRegistry.ts. scripts/language-registry.mjs regenerates the lookup during development. The application uses the bundled data offline and does not contact either registry.
