<?php

namespace Tests\Unit;

use App\Http\Requests\Incidents\IncidentPageRequest;
use App\Http\Requests\Monitoring\MonitoringRecordIndexRequest;
use App\Http\Requests\Monitoring\OpenIncidentIndexRequest;
use Illuminate\Container\Container;
use Illuminate\Routing\Route;
use Illuminate\Translation\ArrayLoader;
use Illuminate\Translation\Translator;
use Illuminate\Validation\Factory;
use PHPUnit\Framework\TestCase;

class MonitoringPageSizeTest extends TestCase
{
    public function test_monitoring_lists_accept_only_page_sizes_in_steps_of_five_up_to_twenty_five(): void
    {
        $incident = new IncidentPageRequest;
        $incident->setRouteResolver(fn () => (new Route('GET', '/monitoring/incidents', fn () => null))->name('monitoring.incidents.index'));
        $validator = new Factory(new Translator(new ArrayLoader, 'en'), new Container);

        foreach ([new MonitoringRecordIndexRequest, new OpenIncidentIndexRequest, $incident] as $request) {
            $rules = $request->rules();
            foreach ([5, 10, 15, 20, 25] as $size) {
                $this->assertTrue($validator->make(['per_page' => (string) $size], $rules)->passes());
            }
            foreach ([0, 7, 26, 30, 50, [5]] as $size) {
                $this->assertTrue($validator->make(['per_page' => $size], $rules)->errors()->has('per_page'));
            }
        }
    }
}
