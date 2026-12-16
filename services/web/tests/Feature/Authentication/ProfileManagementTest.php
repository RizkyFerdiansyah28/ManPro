<?php

namespace Tests\Feature\Authentication;

use Inertia\Testing\AssertableInertia as Assert;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\PostgresFeatureTestCase;

final class ProfileManagementTest extends PostgresFeatureTestCase
{
    public static function roles(): array
    {
        return [['admin'], ['perawat'], ['keluarga']];
    }

    #[DataProvider('roles')]
    public function test_active_user_can_read_and_update_only_their_own_display_name(string $role): void
    {
        $user = $this->account($role);
        $other = $this->account('keluarga');
        $this->actingAs($user)->get('/profil')->assertOk()
            ->assertInertia(fn (Assert $page) => $page->component('Auth/Profile')
                ->where('profile.email', $user->email)->where('profile.role', $role)->missing('profile.password'));

        $this->patchJson('/profil', ['name' => '', 'id' => $other->id, 'role' => 'admin', 'email' => $other->email])
            ->assertUnprocessable()->assertJsonValidationErrors(['name', 'id', 'role', 'email']);
        $this->patch('/profil', ['name' => 'Nama tampilan'])->assertRedirect('/profil')
            ->assertSessionHas('status', 'Profil berhasil diperbarui.');

        $this->assertSame('Nama tampilan', $user->fresh()->name);
        $this->assertSame($role, $user->fresh()->role);
        $this->assertSame($other->name, $other->fresh()->name);
    }

    public function test_guest_and_inactive_account_cannot_access_profile(): void
    {
        $this->get('/profil')->assertRedirect('/login');
        $user = $this->account('perawat', false);
        $this->actingAs($user)->patchJson('/profil', ['name' => 'Nama baru'])->assertRedirect('/login');
        $this->assertSame($user->name, $user->fresh()->name);
    }
}
