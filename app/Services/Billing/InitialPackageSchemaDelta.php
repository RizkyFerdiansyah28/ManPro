<?php

declare(strict_types=1);

namespace App\Services\Billing;

/** Catalog projection for the two additive onboarding migrations on PostgreSQL 18. */
final class InitialPackageSchemaDelta
{
    private const PACKAGE = 'initial_service_packages';

    private const PACKAGE_HASH = '31d705cd8fd2d8912ce25daf5bc3e26f37ba28e3b1e4a91d449d7ff677dfdf24';

    private const ROUTINE_HASH = 'ea475dfdf16c666b0716030229e2f08cb0cc74bdf031963ddb84222a0b280de1';

    private const SOURCES = ['invoices', 'invoice_revisions'];

    public static function routineSource(): string
    {
        self::source('000012_create_initial_service_packages', self::PACKAGE_HASH);

        return self::source('000013_support_initial_package_invoices', self::ROUTINE_HASH);
    }

    public static function fingerprint(string $legacy): string
    {
        return InvoiceCanonical::digest('silansia.invoice.schema.pg18.onboarding.v2', [$legacy, self::PACKAGE_HASH, self::ROUTINE_HASH]);
    }

    public static function legacyProjection(array $columns, array $constraints, array $indexes): array
    {
        $expectedColumns = ['id' => 'uuid', 'elderly_id' => 'uuid', 'family_id' => 'uuid',
            'financial_ownership_period_id' => 'uuid', 'service_class_id' => 'uuid', 'monthly_price' => 'numeric(14,2)',
            'planned_start_on' => 'date', 'status' => 'character varying(24)', 'confirmed_by' => 'uuid',
            'confirmed_at' => 'timestamp(6) with time zone', 'activated_enrollment_id' => 'uuid'];
        $legacyColumns = $seen = [];
        foreach ($columns as $row) {
            if ($row->relname === self::PACKAGE) {
                self::require(($expectedColumns[$row->attname] ?? null) === $row->type && $row->default_expression === null
                    && $row->attnotnull === ($row->attname !== 'activated_enrollment_id'));
                $seen[$row->attname] = true;

                continue;
            }
            if (in_array($row->relname, self::SOURCES, true) && in_array($row->attname, ['initial_service_package_id', 'service_enrollment_id'], true)) {
                self::require($row->type === 'uuid' && $row->attnotnull === false && $row->default_expression === null);
                $seen[$row->relname.'.'.$row->attname] = true;
                if ($row->attname === 'initial_service_package_id') {
                    continue;
                }
                $row = (object) [...(array) $row, 'attnotnull' => true];
            }
            $legacyColumns[] = $row;
        }
        self::require(count($seen) === count($expectedColumns) + 4);

        $expectedConstraints = self::constraints();
        $legacyConstraints = [];
        foreach ($constraints as $row) {
            $key = $row->relname.'.'.$row->conname;
            if (isset($expectedConstraints[$key])) {
                [$type, $definition] = $expectedConstraints[$key];
                self::require($row->contype === $type && self::normalize($row->definition) === self::normalize($definition)
                    && $row->convalidated === true && $row->condeferrable === ($type === 't') && $row->condeferred === ($type === 't'));
                unset($expectedConstraints[$key]);
            } elseif ($row->relname === self::PACKAGE) {
                $column = substr($row->definition, strlen('NOT NULL '));
                self::require(isset($expectedColumns[$column]) && $column !== 'activated_enrollment_id'
                    && $row->definition === 'NOT NULL '.$column
                    && $row->conname === self::PACKAGE.'_'.$column.'_not_null' && $row->contype === 'n'
                    && $row->convalidated === true && $row->condeferrable === false && $row->condeferred === false);
            } else {
                $legacyConstraints[] = $row;
            }
        }
        self::require($expectedConstraints === []);
        foreach (self::SOURCES as $table) {
            $legacyConstraints[] = (object) ['relname' => $table, 'conname' => $table.'_service_enrollment_id_not_null', 'contype' => 'n',
                'condeferrable' => false, 'condeferred' => false, 'convalidated' => true, 'definition' => 'NOT NULL service_enrollment_id'];
        }
        usort($legacyConstraints, fn ($a, $b) => strcmp($a->relname, $b->relname) ?: strcmp($a->conname, $b->conname));

        $expectedIndexes = [
            'invoices_initial_package_unique' => ['invoices', 'initial_service_package_id'],
            'invoices_initial_package_context_unique' => ['invoices', 'id, elderly_id, initial_service_package_id'],
            'initial_service_packages_pkey' => [self::PACKAGE, 'id'],
            'initial_service_packages_resident_unique' => [self::PACKAGE, 'elderly_id'],
            'initial_service_packages_context_unique' => [self::PACKAGE, 'id, elderly_id, family_id, financial_ownership_period_id'],
        ];
        $legacyIndexes = [];
        foreach ($indexes as $row) {
            if (isset($expectedIndexes[$row->name])) {
                [$table, $fields] = $expectedIndexes[$row->name];
                self::require($row->relname === $table && $row->indisvalid === true && $row->indisready === true
                    && $row->definition === "CREATE UNIQUE INDEX {$row->name} ON public.{$table} USING btree ({$fields})");
                unset($expectedIndexes[$row->name]);
            } else {
                self::require($row->relname !== self::PACKAGE);
                $legacyIndexes[] = $row;
            }
        }
        self::require($expectedIndexes === []);

        return [$legacyColumns, $legacyConstraints, $legacyIndexes];
    }

    private static function constraints(): array
    {
        $package = self::PACKAGE;

        return [
            'invoices.invoices_initial_package_unique' => ['u', 'UNIQUE (initial_service_package_id)'],
            'invoices.invoices_initial_package_context_unique' => ['u', 'UNIQUE (id, elderly_id, initial_service_package_id)'],
            'invoices.invoices_initial_package_foreign' => ['f', "FOREIGN KEY (initial_service_package_id, elderly_id, bill_to_family_id, financial_ownership_period_id) REFERENCES {$package}(id, elderly_id, family_id, financial_ownership_period_id) ON DELETE RESTRICT"],
            'invoices.invoices_exact_source_check' => ['c', 'CHECK ((service_enrollment_id IS NULL) <> (initial_service_package_id IS NULL))'],
            'invoices.invoices_onboarding_managed_check' => ['c', 'CHECK (initial_service_package_id IS NULL OR COALESCE(billing_schema_version = 1::smallint, false))'],
            'invoice_revisions.billing_revisions_initial_package_foreign' => ['f', 'FOREIGN KEY (invoice_id, elderly_id, initial_service_package_id) REFERENCES invoices(id, elderly_id, initial_service_package_id) ON DELETE RESTRICT'],
            'invoice_revisions.billing_revisions_exact_source_check' => ['c', 'CHECK ((service_enrollment_id IS NULL) <> (initial_service_package_id IS NULL))'],
            "$package.$package".'_pkey' => ['p', 'PRIMARY KEY (id)'],
            "$package.$package".'_resident_unique' => ['u', 'UNIQUE (elderly_id)'],
            "$package.$package".'_context_unique' => ['u', 'UNIQUE (id, elderly_id, family_id, financial_ownership_period_id)'],
            "$package.$package".'_owner_foreign' => ['f', 'FOREIGN KEY (financial_ownership_period_id, elderly_id, family_id) REFERENCES financial_ownership_periods(id, elderly_id, family_id) ON DELETE RESTRICT'],
            "$package.$package".'_activation_foreign' => ['f', 'FOREIGN KEY (activated_enrollment_id, elderly_id) REFERENCES service_enrollments(id, elderly_id) ON DELETE RESTRICT'],
            "$package.$package".'_elderly_id_fkey' => ['f', 'FOREIGN KEY (elderly_id) REFERENCES elderlies(id) ON DELETE RESTRICT'],
            "$package.$package".'_family_id_fkey' => ['f', 'FOREIGN KEY (family_id) REFERENCES users(id) ON DELETE RESTRICT'],
            "$package.$package".'_service_class_id_fkey' => ['f', 'FOREIGN KEY (service_class_id) REFERENCES service_classes(id) ON DELETE RESTRICT'],
            "$package.$package".'_confirmed_by_fkey' => ['f', 'FOREIGN KEY (confirmed_by) REFERENCES users(id) ON DELETE RESTRICT'],
            "$package.$package".'_price_check' => ['c', "CHECK (monthly_price <> 'NaN'::numeric AND monthly_price >= 0)"],
            "$package.$package".'_status_check' => ['c', "CHECK (status::text = ANY (ARRAY['confirmed', 'needs_review', 'activated']::text[]))"],
            "$package.$package".'_start_check' => ['c', "CHECK (planned_start_on >= (confirmed_at AT TIME ZONE 'Asia/Jakarta')::date)"],
            "$package.billing_initial_package_final" => ['t', 'TRIGGER DEFERRABLE INITIALLY DEFERRED'],
        ];
    }

    private static function normalize(string $expression): string
    {
        if (! str_starts_with($expression, 'CHECK')) {
            return str_replace('REFERENCES public.', 'REFERENCES ', $expression);
        }

        // Bentuk CHECK di atas masing-masing hanya mempunyai satu operator boolean
        // atau satu perbandingan. Normalisasi dekorasi deparser, pertahankan nilai literal.
        $expression = str_replace("'1'::smallint", '1::smallint', $expression);

        return preg_replace_callback("/'(?:[^']|'')*'|[^']+/", static function (array $parts): string {
            if (str_starts_with($parts[0], "'")) {
                return $parts[0];
            }
            $expression = preg_replace('/::(?:character varying|numeric|text)(?:\[\])?/', '', $parts[0]);

            return preg_replace('/[\s()]/', '', $expression);
        }, $expression);
    }

    private static function source(string $name, string $hash): string
    {
        $path = database_path("migrations/2026_11_24_$name.php");
        self::require(is_file($path) && is_readable($path));
        $source = str_replace("\r\n", "\n", file_get_contents($path));
        self::require(hash_equals($hash, hash('sha256', $source)));

        return $source;
    }

    private static function require(bool $valid): void
    {
        if (! $valid) {
            throw new InvoiceIssuanceFailure('onboarding_schema_mismatch');
        }
    }
}
