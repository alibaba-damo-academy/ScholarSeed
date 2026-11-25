import React from 'react'
import { ArrowLeft, Hammer, Plug } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { SKILL_SURFACE_SETTINGS } from '../../../../skills'
import { getSkills, setSkillActive } from '../../api'
import { skillsWorkbenchTools } from './tools'
import type { FeatureModule } from '../../contracts/features'
import { Skills } from '../../components/business/Skills'
import { Button, Page, PageBody, Tabs, TabsList, TabsTrigger } from '../../components/ui'
import { useApp } from '../../store'
import { Connectors } from './Connectors'

const NAVIGATION_TRIGGER_CLASS =
  '!h-[var(--vds-control-height-md)] !gap-[calc(var(--vds-space-3)/2)] !pl-[var(--vds-space-2)] !pr-[var(--vds-space-3)] !py-[calc(var(--vds-space-3)/2)] !rounded-[var(--vds-radius-4)] [font-family:var(--vds-font-serif)] !text-[length:var(--vds-font-subhead)] !font-[var(--vds-fw-medium)] !leading-[var(--vds-space-5)] data-[state=active]:!bg-[var(--vds-brand-light-bg-default)] data-[state=active]:!text-[var(--vds-brand-text-primary)] data-[state=active]:!shadow-none'

function SkillCenter(): React.JSX.Element {
  const { t } = useTranslation('skills')
  const { t: components } = useTranslation('components')
  const { state, act } = useApp()
  const returnProject = state.projects.find(
    (project) => project.id === state.workbenchReturnProjectId
  )
  const [section, setSection] = React.useState('skills')
  const target = state.skillCenterTarget
  React.useLayoutEffect(() => {
    if (target) setSection(target.section ?? 'skills')
  }, [target])
  const navigation = (
    <Tabs value={section} onValueChange={(value) => setSection(String(value))}>
      <TabsList
        aria-label={t('connectors.navigation')}
        className="!h-[var(--vds-control-height-md)] !justify-start !gap-[var(--vds-space-2)] !bg-transparent !p-0 [&>span]:hidden"
      >
        <TabsTrigger value="skills" className={NAVIGATION_TRIGGER_CLASS}>
          <Hammer aria-hidden="true" className="size-[var(--vds-icon-8)]" />
          {t('connectors.skills')}
        </TabsTrigger>
        <TabsTrigger value="connectors" className={NAVIGATION_TRIGGER_CLASS}>
          <Plug aria-hidden="true" className="size-[var(--vds-icon-8)]" />
          {t('connectors.title')}
        </TabsTrigger>
      </TabsList>
    </Tabs>
  )
  return (
    <Page
      padding="none"
      className={`h-full overflow-hidden [[data-theme=dark]_&]:bg-[var(--vds-bg-page)] pt-[var(--vds-space-6)] pb-[var(--vds-space-4)] ${section === 'skills' ? '[--vds-catalog-inset:var(--vds-space-6)]' : 'px-[var(--vds-space-6)]'}`}
      data-testid="skill-center"
    >
      {returnProject && (
        <Button
          variant="ghost"
          className={`mb-[var(--vds-space-3)] w-fit ${section === 'skills' ? 'mx-[var(--vds-space-6)]' : ''}`}
          data-testid="skills-return-conversation"
          icon={<ArrowLeft aria-hidden="true" />}
          onClick={() => {
            act.selectProject(returnProject.id)
            act.openWorkbenchView('resource', { preserveProject: true })
          }}
        >
          {components('composer.returnSkillConversation')}
        </Button>
      )}
      <PageBody className="min-h-0 flex-1 grid-rows-[minmax(0,1fr)]">
        {section === 'skills' ? (
          <Skills
            navigation={navigation}
            target={target}
            detailContentClassName="!left-[calc(50%+var(--vds-layout-rail-width)/2)] [--vds-skills-document-viewport-width:min(var(--vds-skills-document-width),calc(100vw-var(--vds-layout-rail-width)-var(--vds-space-8)))]"
          />
        ) : (
          <Connectors navigation={navigation} />
        )}
      </PageBody>
    </Page>
  )
}

export function skillsFeature(): FeatureModule {
  return {
    id: 'skills',
    workbenchTools: skillsWorkbenchTools({
      get: async (name) => (await getSkills(SKILL_SURFACE_SETTINGS)).find(skill => skill.name === name),
      save: setSkillActive,
    }),
    activityItems: [
      {
        key: 'skills',
        label: (i18n) => i18n.getFixedT(null, 'layout')('extensions'),
        icon: 'sparkle',
        order: 40,
      },
    ],
    panels: [
      {
        key: 'skills',
        title: (i18n) => i18n.getFixedT(null, 'layout')('extensions'),
        slot: 'page',
        render: () => <SkillCenter />,
      },
    ],
  }
}
