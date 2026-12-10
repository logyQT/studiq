'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { APP_ERRORS } from '@studiq/server/lib/errors';
import { type RegisterInput, RegisterSchema } from '@studiq/server/models/auth.model';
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
  Skeleton,
  Spinner,
} from '@studiq/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Suspense, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { useAuth } from '@/components/providers/AuthProvider';
import { ApiError, apiGet, apiPost } from '@/lib/api';
import { translateErrorCode } from '@/lib/error-messages';

function JoinSkeleton() {
  const t = useTranslations('RegisterPage');

  return (
    <Card className="w-full max-w-md mx-auto shadow-lg border-sidebar-border bg-sidebar">
      <CardHeader className="space-y-2">
        <Skeleton className="h-6 w-1/2" />
        <Skeleton className="h-4 w-3/4" />
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-10 w-full" />
        </div>
        <div className="space-y-2">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-10 w-full" />
        </div>
        <div className="space-y-2">
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-10 w-full" />
        </div>
        <Skeleton className="h-10 w-full mt-4" />
        <div className="flex items-center justify-center gap-2 pt-2">
          <Spinner className="h-4 w-4" />
          <span className="text-sm text-muted-foreground">{t('verifying_invitation')}</span>
        </div>
      </CardContent>
    </Card>
  );
}

function JoinContent() {
  const t = useTranslations('RegisterPage');
  const tErr = useTranslations('Errors');
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get('token');
  const { user, isLoading: authLoading } = useAuth();

  const [isVerifying, setIsVerifying] = useState(true);

  const form = useForm<RegisterInput>({
    resolver: zodResolver(RegisterSchema),
    defaultValues: {
      name: '',
      email: '',
      password: '',
    },
  });

  useEffect(() => {
    if (!token) {
      router.replace('/register');
      return;
    }

    // A signed-in visitor cannot register again, and a signed-in wrong account
    // must not lose the invitation: hand the token to the setup join step
    // (ADR-0016 §4.5).
    if (!authLoading && user) {
      router.replace(`/setup?intent=join&token=${encodeURIComponent(token)}`);
      return;
    }

    // The claim is unknown until `/auth/me` answers; holding here keeps the
    // signup form from flashing in front of a signed-in visitor.
    if (authLoading) return;

    async function verifyToken() {
      try {
        const invitation = await apiGet<{ email: string }>(
          `/api/v1/organization/invites?token=${token}`,
        );

        form.setValue('email', invitation.email);
      } catch (error) {
        // A rejected token is the expected 4xx; anything else is a transport failure.
        toast.error(
          error instanceof ApiError
            ? t('invite_invalid')
            : translateErrorCode(tErr, APP_ERRORS.INTERNAL_SERVER.code),
        );
        router.replace('/register');
      } finally {
        setIsVerifying(false);
      }
    }

    void verifyToken();
  }, [token, router, form, t, tErr, user, authLoading]);

  async function onSubmit(values: RegisterInput) {
    try {
      // The invitation token is what makes registration join the organization;
      // the backend validates it and accepts it after e-mail verification (#311).
      await apiPost('/api/v1/auth/register', { ...values, inviteToken: token ?? undefined });

      toast.success(t('success_header'), {
        description: t('SUCCESS_ACTIVATION_LINK_SENT'),
      });

      router.push('/login');
    } catch (error) {
      toast.error(
        translateErrorCode(
          tErr,
          error instanceof ApiError ? error.code : APP_ERRORS.INTERNAL_SERVER.code,
        ),
      );
    }
  }

  // Show Skeleton while fetching invitation details
  if (isVerifying) {
    return <JoinSkeleton />;
  }

  return (
    <Card className="w-full max-w-md mx-auto shadow-lg border-sidebar-border bg-sidebar">
      <CardHeader>
        <CardTitle>{t('join_title')}</CardTitle>
        <CardDescription>{t('join_desc')}</CardDescription>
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
                    <Input autoComplete="name" placeholder={t('name_placeholder')} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('email_label')}</FormLabel>
                  <FormControl>
                    <Input {...field} readOnly className="bg-muted cursor-not-allowed" />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('password_label')}</FormLabel>
                  <FormControl>
                    <Input type="password" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <Button type="submit" className="w-full">
              {t('activate_account')}
            </Button>
          </form>
        </Form>
      </CardContent>
    </Card>
  );
}

export default function JoinPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <Suspense fallback={<JoinSkeleton />}>
        <JoinContent />
      </Suspense>
    </div>
  );
}
