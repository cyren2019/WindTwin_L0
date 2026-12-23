#include "fmi2Functions.h"
#include "model_data.h"
#include <math.h>
#include <string.h>

enum { TURBINE=0, AERO, PITCH, DRIVETRAIN, DFIG };
enum {
    WIND, CMD1, CMD2, CMD3, CMD_T, IN_RPM, BETA_IN1, BETA_IN2, BETA_IN3,
    IN_AERO_W, IN_TORQUE, IN_GEN_RPM,
    OUT_RPM=16, OUT_GEN_RPM, OUT_BETA1, OUT_BETA2, OUT_BETA3, OUT_TORQUE,
    OUT_AERO_W, OUT_STATOR_W, OUT_BRANCH_W, OUT_GRID_W, OUT_CP, OUT_TSR,
    OUT_SHAFT_NM, OUT_SLIP,
    RADIUS=40, DENSITY, ROTOR_BASE, GEN_BASE, SYNC_RPM, POWER_BASE,
    ROTOR_INERTIA, GEN_INERTIA, SHAFT_D, SHAFT_K, INIT_SPEED, PITCH_TAU, TORQUE_TAU, TORQUE_MAX
};
enum { WR, WG, TWIST, B1, B2, B3, TQ, NSTATES };
typedef struct {
    fmi2CallbackFunctions callbacks;
    double v[64];
    double x[NSTATES];
    double time;
    int stage;
    fmi2Status last;
} Instance;

static const double rad_per_rpm = 0.10471975511965977462;
static double clamp(double x,double low,double high) { return fmin(high, fmax(low, x)); }

static size_t index_below(const double *axis, size_t count, double a) {
    size_t i=0, j=count-1;
    while (j-i>1) {
        size_t mid=(i+j)/2;
        if (axis[mid]<=a) i=mid;
        else j=mid;
    }
    return i;
}

static double cp_at(double tsr, double beta) {
    const double x=clamp(tsr, tsr_axis[0], tsr_axis[TSR_COUNT-1]);
    const double y=clamp(beta, beta_axis[0], beta_axis[BETA_COUNT-1]);
    const size_t i=index_below(tsr_axis, TSR_COUNT, x);
    const size_t j=index_below(beta_axis, BETA_COUNT, y);
    const double tx=(x-tsr_axis[i])/(tsr_axis[i+1]-tsr_axis[i]);
    const double ty=(y-beta_axis[j])/(beta_axis[j+1]-beta_axis[j]);
    const double a=cp_table[i][j]+ty*(cp_table[i][j+1]-cp_table[i][j]);
    const double b=cp_table[i+1][j]+ty*(cp_table[i+1][j+1]-cp_table[i+1][j]);
    return a+tx*(b-a);
}

static double aero(const double *v, double rpm, double beta, double *tsr, double *cp) {
    *tsr=rpm*rad_per_rpm*v[RADIUS]/v[WIND];
    *cp=cp_at(*tsr,beta);
    const double k=.5*v[DENSITY]*3.14159265358979323846*v[RADIUS]*v[RADIUS];
    return k*v[WIND]*v[WIND]*v[WIND]*(*cp);
}

static void derivative(const Instance *m, const double *x, double *d) {
    const double *v=m->v;
    for(size_t i=0;i<NSTATES;i++) d[i]=0.;
    if(MODEL_KIND==TURBINE || MODEL_KIND==DRIVETRAIN) {
        double cp=0.,tsr=0.;
        const double pa=MODEL_KIND==TURBINE?
            aero(v,x[WR]*v[ROTOR_BASE],(x[B1]+x[B2]+x[B3])/3.,&tsr,&cp):v[IN_AERO_W];
        const double t=MODEL_KIND==TURBINE?x[TQ]:v[IN_TORQUE];
        const double shaft=v[SHAFT_K]*x[TWIST]+v[SHAFT_D]*(x[WR]-x[WG]);
        const double torque=t*(v[GEN_BASE]*(188.496/1800.))/v[POWER_BASE];
        d[WR]=(pa/v[POWER_BASE]/fmax(x[WR],.05)-shaft)/v[ROTOR_INERTIA];
        d[WG]=(shaft-torque)/v[GEN_INERTIA];
        d[TWIST]=x[WR]-x[WG];
    }
    if(MODEL_KIND==TURBINE || MODEL_KIND==PITCH) {
        for(size_t i=0;i<3;i++) d[B1+i]=(v[CMD1+i]-x[B1+i])/v[PITCH_TAU];
    }
    if(MODEL_KIND==TURBINE || MODEL_KIND==DFIG) {
        d[TQ]=(fmin(v[CMD_T],v[TORQUE_MAX])-x[TQ])/v[TORQUE_TAU];
    }
}

static void outputs(Instance *m) {
    double *v=m->v;
    const double *x=m->x;
    if(MODEL_KIND==DRIVETRAIN || MODEL_KIND==TURBINE) {
        const double shaft=v[SHAFT_K]*x[TWIST]+v[SHAFT_D]*(x[WR]-x[WG]);
        v[OUT_RPM]=x[WR]*v[ROTOR_BASE];
        v[OUT_GEN_RPM]=x[WG]*v[GEN_BASE];
        v[OUT_SHAFT_NM]=shaft*v[POWER_BASE]/(v[ROTOR_BASE]*rad_per_rpm);
    }
    if(MODEL_KIND==AERO || MODEL_KIND==TURBINE) {
        const double rpm=MODEL_KIND==AERO?v[IN_RPM]:v[OUT_RPM];
        const double beta=MODEL_KIND==AERO?(v[BETA_IN1]+v[BETA_IN2]+v[BETA_IN3])/3.:
            (x[B1]+x[B2]+x[B3])/3.;
        v[OUT_AERO_W]=aero(v,rpm,beta,&v[OUT_TSR],&v[OUT_CP]);
    }
    if(MODEL_KIND==PITCH || MODEL_KIND==TURBINE) {
        for(size_t i=0;i<3;i++)v[OUT_BETA1+i]=x[B1+i];
    }
    if(MODEL_KIND==DFIG || MODEL_KIND==TURBINE) {
        const double rpm=MODEL_KIND==DFIG?v[IN_GEN_RPM]:v[OUT_GEN_RPM];
        const double torque=x[TQ];
        v[OUT_TORQUE]=torque;
        v[OUT_SLIP]=1.-rpm/v[SYNC_RPM];
        v[OUT_GRID_W]=torque*rpm*(188.496/1800.);
        v[OUT_STATOR_W]=torque*v[SYNC_RPM]*(188.496/1800.);
        v[OUT_BRANCH_W]=v[OUT_GRID_W]-v[OUT_STATOR_W];
    }
}

static void initial_state(Instance *m) {
    memset(m->x,0,sizeof m->x);
    m->x[WR]=m->x[WG]=m->v[INIT_SPEED];
    outputs(m);
}

const char *fmi2GetVersion(void) { return fmi2Version; }
const char *fmi2GetTypesPlatform(void) { return fmi2TypesPlatform; }

fmi2Component fmi2Instantiate(fmi2String name,fmi2Type type,fmi2String guid,fmi2String resources,
                             const fmi2CallbackFunctions *callbacks,fmi2Boolean visible,fmi2Boolean logging) {
    (void)name;(void)resources;(void)visible;(void)logging;
    if(type!=fmi2CoSimulation || !guid || strcmp(guid, MODEL_GUID) || !callbacks ||
       !callbacks->allocateMemory || !callbacks->freeMemory) return NULL;
    Instance *m=callbacks->allocateMemory(1,sizeof *m);
    if(!m)return NULL;
    m->callbacks=*callbacks;
    fmi2Reset(m);
    return m;
}

void fmi2FreeInstance(fmi2Component c) {
    Instance *m=c;
    if(m)m->callbacks.freeMemory(m);
}

fmi2Status fmi2Reset(fmi2Component c) {
    Instance *m=c;
    if(!m)return fmi2Error;
    memcpy(m->v,defaults,sizeof m->v);
    m->stage=0;
    m->time=0.;
    m->last=fmi2OK;
    initial_state(m);
    return fmi2OK;
}

fmi2Status fmi2SetupExperiment(fmi2Component c,fmi2Boolean tolset,fmi2Real tol,fmi2Real start,
                              fmi2Boolean stopset,fmi2Real stop) {
    Instance *m=c;
    (void)tolset;(void)tol;
    if(!m || m->stage!=0 || !isfinite(start) || (stopset && (!isfinite(stop)||stop<start))) return fmi2Error;
    m->time=start;
    return fmi2OK;
}

fmi2Status fmi2EnterInitializationMode(fmi2Component c) {
    Instance *m=c;
    if(!m || m->stage!=0)return fmi2Error;
    m->stage=1;
    return fmi2OK;
}

fmi2Status fmi2ExitInitializationMode(fmi2Component c) {
    Instance *m=c;
    if(!m || m->stage!=1)return fmi2Error;
    initial_state(m);
    m->stage=2;
    return fmi2OK;
}

fmi2Status fmi2Terminate(fmi2Component c) {
    Instance *m=c;
    if(!m || m->stage!=2)return fmi2Error;
    m->stage=3;
    return fmi2OK;
}

fmi2Status fmi2SetDebugLogging(fmi2Component c,fmi2Boolean loggingOn,size_t nCategories,
                              const fmi2String categories[]) {
    (void)loggingOn;(void)nCategories;(void)categories;
    return c?fmi2OK:fmi2Error;
}

fmi2Status fmi2SetReal(fmi2Component c,const fmi2ValueReference vr[],size_t n,const fmi2Real val[]) {
    Instance *m=c;
    if(!m || m->stage==3)return fmi2Error;
    for(size_t i=0;i<n;i++) {
        const unsigned k=vr[i];
        if(k>=64 || access_type[k]==0 || access_type[k]==2 ||
           (access_type[k]==3 && m->stage>=2) || !isfinite(val[i]) ||
           val[i]<minimum[k] || val[i]>maximum[k])return fmi2Error;
    }
    for(size_t i=0;i<n;i++) m->v[vr[i]]=val[i];
    if(m->stage<2)initial_state(m);
    return fmi2OK;
}

fmi2Status fmi2GetReal(fmi2Component c,const fmi2ValueReference vr[],size_t n,fmi2Real val[]) {
    Instance *m=c;
    if(!m)return fmi2Error;
    outputs(m);
    for(size_t i=0;i<n;i++) {
        if(vr[i]>=64 || !access_type[vr[i]])return fmi2Error;
        val[i]=m->v[vr[i]];
    }
    return fmi2OK;
}

fmi2Status fmi2DoStep(fmi2Component c,fmi2Real t,fmi2Real h,fmi2Boolean no_state_restore) {
    Instance *m=c;
    (void)no_state_restore;
    if(!m || m->stage!=2 || !isfinite(t) || !isfinite(h) || h<=0 ||
       h>10 || fabs(t-m->time)>1e-8*fmax(1.,fabs(m->time)))return fmi2Error;
    double x[NSTATES],a[NSTATES],b[NSTATES],d[NSTATES],z[NSTATES];
    memcpy(x,m->x,sizeof x);
    const unsigned steps=(unsigned)fmax(1.,ceil(h/.01-1e-10));
    const double dt=h/steps;
    if(MODEL_KIND!=AERO) {
        for(unsigned j=0;j<steps;j++){
            derivative(m,x,a);
            for(size_t i=0;i<NSTATES;i++)z[i]=x[i]+dt*a[i]/2.;
            derivative(m,z,b);
            for(size_t i=0;i<NSTATES;i++)z[i]=x[i]+dt*b[i]*.75;
            derivative(m,z,d);
            for(size_t i=0;i<NSTATES;i++)x[i]+=dt*(2.*a[i]+3.*b[i]+4.*d[i])/9.;
        }
        for(size_t i=0;i<NSTATES;i++)if(!isfinite(x[i]))return m->last=fmi2Discard;
        if((MODEL_KIND==TURBINE||MODEL_KIND==DRIVETRAIN)&&(x[WR]<=.05||x[WG]<=.05))
            return m->last=fmi2Discard;
    }
    memcpy(m->x,x,sizeof x);
    m->time=t+h;
    outputs(m);
    return m->last=fmi2OK;
}

fmi2Status fmi2GetStatus(fmi2Component c,const fmi2StatusKind k,fmi2Status *v) {
    if(!c||k!=fmi2DoStepStatus||!v)return fmi2Discard;
    *v=((Instance*)c)->last;
    return fmi2OK;
}

fmi2Status fmi2GetRealStatus(fmi2Component c,const fmi2StatusKind k,fmi2Real *v) {
    if(!c||k!=fmi2LastSuccessfulTime||!v)return fmi2Discard;
    *v=((Instance*)c)->time;
    return fmi2OK;
}

fmi2Status fmi2GetBooleanStatus(fmi2Component c,const fmi2StatusKind k,fmi2Boolean *v) {
    if(!c||k!=fmi2Terminated||!v)return fmi2Discard;
    *v=((Instance*)c)->stage==3;
    return fmi2OK;
}

/* The model declares only Real variables and no optional state or derivative capabilities. */
#define GET_EMPTY(name, type) fmi2Status name(fmi2Component c,const fmi2ValueReference vr[],size_t n,type v[]) { \
    (void)vr;(void)v; return c&&n==0?fmi2OK:fmi2Error; }
#define SET_EMPTY(name, type) fmi2Status name(fmi2Component c,const fmi2ValueReference vr[],size_t n,const type v[]) { \
    (void)vr;(void)v; return c&&n==0?fmi2OK:fmi2Error; }
GET_EMPTY(fmi2GetInteger,fmi2Integer)
GET_EMPTY(fmi2GetBoolean,fmi2Boolean)
GET_EMPTY(fmi2GetString,fmi2String)
SET_EMPTY(fmi2SetInteger,fmi2Integer)
SET_EMPTY(fmi2SetBoolean,fmi2Boolean)
SET_EMPTY(fmi2SetString,fmi2String)
#define UNSUPPORTED(name, params) fmi2Status name params { return fmi2Error; }
UNSUPPORTED(fmi2CancelStep,(fmi2Component c))
UNSUPPORTED(fmi2GetFMUstate,(fmi2Component c,fmi2FMUstate *s))
UNSUPPORTED(fmi2SetFMUstate,(fmi2Component c,fmi2FMUstate s))
UNSUPPORTED(fmi2FreeFMUstate,(fmi2Component c,fmi2FMUstate *s))
UNSUPPORTED(fmi2SerializedFMUstateSize,(fmi2Component c,fmi2FMUstate s,size_t *n))
UNSUPPORTED(fmi2SerializeFMUstate,(fmi2Component c,fmi2FMUstate s,fmi2Byte b[],size_t n))
UNSUPPORTED(fmi2DeSerializeFMUstate,(fmi2Component c,const fmi2Byte b[],size_t n,fmi2FMUstate *s))
UNSUPPORTED(fmi2GetDirectionalDerivative,(fmi2Component c,const fmi2ValueReference u[],size_t nu,
    const fmi2ValueReference k[],size_t nk,const fmi2Real dk[],fmi2Real du[]))
UNSUPPORTED(fmi2SetRealInputDerivatives,(fmi2Component c,const fmi2ValueReference v[],size_t n,
    const fmi2Integer order[],const fmi2Real value[]))
UNSUPPORTED(fmi2GetRealOutputDerivatives,(fmi2Component c,const fmi2ValueReference v[],size_t n,
    const fmi2Integer order[],fmi2Real value[]))
UNSUPPORTED(fmi2GetIntegerStatus,(fmi2Component c,const fmi2StatusKind k,fmi2Integer *v))
UNSUPPORTED(fmi2GetStringStatus,(fmi2Component c,const fmi2StatusKind k,fmi2String *v))
