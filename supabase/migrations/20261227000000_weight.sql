-- Peso do usuário (kg), usado só pra estimar calorias no navegador.
alter table public.profile
  add column if not exists weight_kg real check (weight_kg is null or (weight_kg between 20 and 300));
