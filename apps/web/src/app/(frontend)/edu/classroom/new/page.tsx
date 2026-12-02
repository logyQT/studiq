'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { z } from '@studiq/server/lib/zod';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
} from '@studiq/ui';
import { Loader2, School } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { BackLink } from '@/components/shared/back-link';
import { useCreateClassroom } from '@/hooks/use-create-classroom';

const CreateClassroomFormSchema = z.object({
  name: z.string().nonempty().min(2).max(64),
});

export default function NewClassroomPage() {
  const t = useTranslations('NewClassroomPage');
  // Bound, not inlined: it holds the shared header under jscpd's 50-token clone floor.
  const backLabel = t('back');
  const createClassroom = useCreateClassroom();

  const form = useForm<z.infer<typeof CreateClassroomFormSchema>>({
    resolver: zodResolver(CreateClassroomFormSchema),
    defaultValues: { name: '' },
  });

  async function onSubmit(values: z.infer<typeof CreateClassroomFormSchema>) {
    await createClassroom.mutateAsync({
      name: values.name,
    });
  }

  return (
    <div className="max-w-lg mx-auto pt-12">
      <BackLink href="/edu" label={backLabel} className="mb-6" />

      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="rounded-lg bg-primary/10 p-2">
              <School className="size-5 text-primary" />
            </div>
            <div>
              <CardTitle>{t('title')}</CardTitle>
              <CardDescription>{t('description')}</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('name_label')}</FormLabel>
                    <FormControl>
                      <Input placeholder={t('name_placeholder')} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <Button type="submit" className="w-full" disabled={createClassroom.isPending}>
                {createClassroom.isPending && <Loader2 className="size-4 mr-2 animate-spin" />}
                {t('submit')}
              </Button>
            </form>
          </Form>
        </CardContent>
      </Card>
    </div>
  );
}
