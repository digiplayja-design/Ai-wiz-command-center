alter table public.korlix_rici_office_media
  drop constraint korlix_rici_office_media_clip_check,
  add constraint korlix_rici_office_media_clip_check check (clip in (
    'cue','visit','return','voice','anam-cue','anam-visit','anam-return','anam-room','anam-working-room',
    'anam-listening-office','anam-consult-visit','anam-consult-hold','anam-consult-return'
  ));
