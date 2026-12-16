<?php

namespace App\Http\Controllers\Auth;

use App\Models\User;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Inertia\Inertia;
use Inertia\Response;

final class ProfileController
{
    public function show(Request $request): Response
    {
        $user = $request->user();
        abort_unless($user->is_active, 403);

        return Inertia::render('Auth/Profile', ['profile' => $user->only('name', 'email', 'role')]);
    }

    public function update(Request $request): RedirectResponse
    {
        $user = $request->user();
        abort_unless($user->is_active, 403);
        $data = $request->validate([
            'name' => ['required', 'string', 'max:120'],
            'id' => ['prohibited'],
            'email' => ['prohibited'],
            'role' => ['prohibited'],
            'is_active' => ['prohibited'],
            'password' => ['prohibited'],
        ]);
        abort_unless(User::whereKey($user->getKey())->where('is_active', true)->update(['name' => $data['name']]) === 1, 403);

        return to_route('profile.show')->with('status', 'Profil berhasil diperbarui.');
    }
}
