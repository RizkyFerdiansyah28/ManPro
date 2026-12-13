<?php

return [
    // Profil invoice-staging mempunyai admission tersendiri. Profil publik tetap tertutup.
    'enabled' => env('INVOICE_ISSUANCE_ENABLED', false),
    'staging_database_oid' => env('SILANSIA_INVOICE_STAGE_DATABASE_OID'),
    'staging_database_binding' => env('SILANSIA_INVOICE_STAGE_DATABASE_BINDING'),
    'staging_payment_mode' => env('SILANSIA_INVOICE_STAGE_PAYMENT_MODE', 'disabled'),
];
