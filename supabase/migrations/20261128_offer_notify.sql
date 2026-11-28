-- Додо, 28.11.2026: имейл до координатора при приемане / промени / въпрос от онлайн офертата.
-- Тригерът праща само номера на събитието към функцията offer-notify; тя сама чете данните
-- и маркира notified_at, затова няма второ писмо за едно и също събитие.
create extension if not exists pg_net with schema extensions;

alter table public.offer_events add column if not exists notified_at timestamptz;

create or replace function public.offer_events_notify()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  perform net.http_post(
    url := 'https://ncwiyhndgyssepaqyiss.supabase.co/functions/v1/offer-notify',
    body := jsonb_build_object('event_id', new.id),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
  return new;
end;
$$;

revoke all on function public.offer_events_notify() from public, anon, authenticated;

drop trigger if exists offer_events_notify on public.offer_events;
create trigger offer_events_notify
  after insert on public.offer_events
  for each row when (new.kind in ('accept', 'change', 'ask'))
  execute function public.offer_events_notify();
